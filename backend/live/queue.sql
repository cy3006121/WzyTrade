-- Install the file emitted by scripts/build-worker.mjs. Safe to reapply to
-- v2.4. The database retains request IDs and validation outcomes, not bars.
create schema if not exists wzy_private;
revoke all on schema wzy_private from public, anon, authenticated;
grant usage on schema wzy_private to service_role;
create table if not exists wzy_private.input (
  ticker text primary key check (ticker ~ '^[A-Z]{1,6}([.][A-Z])?$'),
  day date, request_id bigint, sent_at timestamptz, attempts integer not null default 0
);
alter table wzy_private.input add column if not exists reason text;
alter table wzy_private.input enable row level security;
revoke all on wzy_private.input from public, anon, authenticated;
grant select(ticker,day,reason),update(reason) on wzy_private.input to service_role;
insert into wzy_private.input(ticker) select unnest(array[/* symbols */])
  on conflict(ticker) do nothing;
do $$
begin
  if (select count(*) from wzy_private.input)<>618 then raise exception 'Review universe before changing membership'; end if;
end;
$$;

-- The short lease serializes workers across overlapping schedules. A timeout
-- is recoverable after the edge worker's wall-time limit and visible in runs.
create table if not exists wzy_private.runs (
  id bigint generated always as identity primary key,
  mode text not null check(mode in ('market','close')),
  target date not null,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  status text not null default 'pending' check(status in ('pending','ok','degraded','failed')),
  reason text check(reason ~ '^[A-Z_]{1,40}$'),
  counts int[],
  missing text[]
);
create index if not exists wzy_runs_lookup on wzy_private.runs(mode,target,started_at desc);
alter table wzy_private.runs enable row level security;
revoke all on wzy_private.runs from public, anon, authenticated;
grant select,insert,update on wzy_private.runs to service_role;

create or replace function public.wzy_live_start(kind text, trading_day date)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare token bigint;
begin
  perform pg_advisory_xact_lock(617,617);
  if exists(select from wzy_private.runs where status='pending' and started_at>now()-interval '3 minutes') then
    return null;
  end if;
  update wzy_private.runs set status='failed',reason='WORKER_TIMEOUT',finished_at=now()
    where status='pending' and started_at<=now()-interval '3 minutes';
  insert into wzy_private.runs(mode,target) values(kind,trading_day) returning id into token;
  return jsonb_build_object('token',token,'attempts',
    (select count(*) from wzy_private.runs where mode=kind and target=trading_day));
end;
$$;
create or replace function public.wzy_live_finish(token bigint, outcome text, code text, coverage int[], absent text[])
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update wzy_private.runs set finished_at=clock_timestamp(),status=outcome,reason=code,
    counts=coverage,missing=absent where id=token and status='pending';
  return found;
end;
$$;
create or replace function public.wzy_close_review(target date, retry jsonb)
returns void language sql security invoker set search_path = '' as $$
  update wzy_private.input i set reason=retry->>i.ticker where i.day=target and
    i.reason is distinct from retry->>i.ticker
$$;
revoke all on function public.wzy_live_start(text,date),public.wzy_live_finish(bigint,text,text,int[],text[]),
  public.wzy_close_review(date,jsonb) from public, anon, authenticated;
grant execute on function public.wzy_live_start(text,date),public.wzy_live_finish(bigint,text,text,int[],text[]),
  public.wzy_close_review(date,jsonb) to service_role;

create or replace function wzy_private.stage() returns int
language plpgsql set search_path = '' as $$
declare
  target date;
  first_day date;
  last_time timestamptz;
  item record;
  queued integer:=0;
begin
  if not pg_try_advisory_xact_lock(617,617) then return 0; end if;
  select session_date,closes_at into target,last_time from public.market_sessions
    where closes_at<=now()-interval '45 minutes' order by session_date desc limit 1;
  if target is null or now()>last_time+interval '4 hours' then return 0; end if;
  if exists(select from wzy_private.runs where status='pending' and mode='close'
    and started_at>now()-interval '3 minutes') then return 0; end if;
  select session_date into first_day from public.market_sessions where session_date<=target
    order by session_date desc offset 252 limit 1;
  if first_day is null then return 0; end if;
  if exists(select from wzy_private.input i join net._http_response r on i.request_id=r.id
    where i.day=target and r.status_code=429 and i.sent_at>now()-interval '30 minutes') then return 0; end if;
  if exists(select from wzy_private.quotes q join net._http_response r on q.request_id=r.id
    where r.status_code=429 and q.sent_at>now()-interval '30 minutes') then return 0; end if;
  for item in select i.ticker from wzy_private.input i left join net._http_response r on r.id=i.request_id
    where i.day is distinct from target or (i.attempts<3 and i.sent_at<now()-interval '12 minutes'
      and (i.reason is not null or r.status_code is distinct from 200 or r.timed_out or r.content is null))
    order by i.day nulls first,i.attempts,i.ticker limit 62
  loop
    update wzy_private.input set day=target,sent_at=now(),reason=null,
      attempts=case when day=target then attempts+1 else 1 end,
      request_id=net.http_get(url=>'https://query1.finance.yahoo.com/v8/finance/chart/'||
        replace(item.ticker,'.','-')||'?interval=1d&period1='||
        extract(epoch from (first_day::timestamp at time zone 'America/New_York'))::bigint||
        '&period2='||least(extract(epoch from ((target+1)::timestamp at time zone 'America/New_York'))::bigint,
        extract(epoch from now())::bigint)||'&events=splits&includePrePost=false',timeout_milliseconds=>12000)
    where ticker=item.ticker;
    queued:=queued+1;
  end loop;
  return queued;
end;
$$;
revoke all on function wzy_private.stage() from public, anon, authenticated;

-- HTTP 200 can still be HTML, an error page or truncated JSON. Invalid data
-- is returned as a missing item to the worker so only that ticker is retried.
create or replace function wzy_private.safe_json(body text, byte_limit int) returns jsonb
language plpgsql immutable strict set search_path = '' as $$
begin
  if octet_length(body)>byte_limit or left(ltrim(body),1)<>'{' then return null; end if;
  return body::jsonb;
exception when data_exception then return null;
end;
$$;
revoke all on function wzy_private.safe_json(text,int) from public, anon, authenticated;

-- Definer bridge only in the unexposed schema: no caller-supplied URL or
-- arbitrary request id. Both layers require the service role.
create or replace function wzy_private.close_inputs(target date, offset_rows int)
returns table(ticker text, payload jsonb)
language sql stable security definer set search_path = '' as $$
  select i.ticker, case when r.status_code=200 then wzy_private.safe_json(r.content,500000) end
  from wzy_private.input i left join net._http_response r on r.id=i.request_id
  where i.day=target and offset_rows between 0 and 617 order by i.ticker limit 20 offset greatest(0,offset_rows)
$$;
create or replace function public.wzy_close_inputs(target date, offset_rows int)
returns table(ticker text, payload jsonb) language sql stable security invoker set search_path = '' as $$
  select * from wzy_private.close_inputs(target,offset_rows)
$$;
revoke all on function public.wzy_close_inputs(date,int),wzy_private.close_inputs(date,int) from public, anon, authenticated;
grant execute on function public.wzy_close_inputs(date,int),wzy_private.close_inputs(date,int) to service_role;
