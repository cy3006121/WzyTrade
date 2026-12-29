-- Run once with the reviewed universe substituted by build-worker.mjs.
-- Only request IDs are persisted. The response bodies expire with pg_net.
create schema if not exists wzy_private;
revoke all on schema wzy_private from public, anon, authenticated;
create table wzy_private.input (
  ticker text primary key check (ticker ~ '^[A-Z]{1,6}([.][A-Z])?$'),
  day date, request_id bigint, sent_at timestamptz, attempts integer not null default 0
);
alter table wzy_private.input enable row level security;
revoke all on wzy_private.input from public, anon, authenticated;
insert into wzy_private.input(ticker) select unnest(array[/* symbols */]);

create function wzy_private.stage() returns int
language plpgsql set search_path = '' as $$
declare
  target date;
  first_day date;
  last_time timestamptz;
  item record;
  queued integer:=0;
begin
  if not pg_try_advisory_xact_lock(617,253) then return 0; end if;
  select session_date,closes_at into target,last_time from public.market_sessions
    where closes_at<=now()-interval '45 minutes' order by session_date desc limit 1;
  if target is null or now()>last_time+interval '12 hours' then return 0; end if;
  select session_date into first_day from public.market_sessions where session_date<=target
    order by session_date desc offset 252 limit 1;
  if first_day is null then return 0; end if;
  -- Back off the entire job on provider throttling.
  if exists(select from wzy_private.input i join net._http_response r on i.request_id=r.id
    where i.day=target and r.status_code=429 and i.sent_at>now()-interval '30 minutes') then return 0; end if;
  for item in select i.ticker from wzy_private.input i left join net._http_response r on r.id=i.request_id
    where i.day is distinct from target or (i.attempts<3 and i.sent_at<now()-interval '12 minutes'
      and (r.status_code is distinct from 200 or r.timed_out or r.content is null))
    order by i.day nulls first, i.attempts, i.ticker limit 62
  loop
    update wzy_private.input set day=target,sent_at=now(),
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

-- Only the server worker may read the staged chart responses. It cannot
-- supply a network request ID, URL, or select a different HTTP response.
create function public.wzy_close_inputs(target date, offset_rows int)
returns table(ticker text, payload jsonb)
language sql stable security definer set search_path = '' as $$
  select i.ticker, case when r.status_code=200 and length(r.content)<500000
    and left(ltrim(r.content),1)='{' then r.content::jsonb end
  from wzy_private.input i left join net._http_response r on r.id=i.request_id
  where i.day=target and offset_rows between 0 and 617 order by i.ticker limit 20 offset offset_rows
$$;
revoke all on function public.wzy_close_inputs(date,int) from public, anon, authenticated;
grant execute on function public.wzy_close_inputs(date,int) to service_role;
