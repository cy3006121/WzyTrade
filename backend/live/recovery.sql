-- Only the prior completed session can be amended. No raw data is retained
-- beyond pg_net's regular TTL. Each morning has at most two small waves.
alter table wzy_private.input add column if not exists repair_at timestamptz;
alter table wzy_private.input add column if not exists repair_id bigint;
alter table wzy_private.input add column if not exists backup_id bigint;
alter table wzy_private.input add column if not exists repair_attempts smallint not null default 0;
create or replace function wzy_private.repair_close() returns integer
language plpgsql security invoker set search_path='' as $$
declare
  d date;
  lo date;
  last_close timestamptz;
  next_open timestamptz;
  item record;
  n integer:=0;
  missing text[];
begin
  if not pg_try_advisory_xact_lock(617,617) then return 0; end if;
  select session_date,closes_at into d,last_close from public.market_sessions
    where closes_at<now() order by closes_at desc limit 1;
  select min(opens_at) into next_open from public.market_sessions where session_date>d;
  if last_close is null or next_open is null or now()<last_close+interval '6 hours'
     or now()>=next_open-interval '30 minutes' or now()>last_close+interval '22 hours'
     or exists(select from wzy_private.runs where status='pending' and started_at>now()-interval '3 minutes')
     or wzy_private.rate_limited() then return 0; end if;
  select session_date into lo from public.market_sessions where session_date<=d
    order by session_date desc offset 252 limit 1;
  if lo is null or not exists(select from wzy_private.runs where target=d and mode='close'
      and status='degraded' and reason='REPAIR_NEEDED') then return 0; end if;
  select array_agg(i.ticker order by i.ticker) into missing from wzy_private.input i
    where i.day=d and i.reason is not null and i.ticker<>'SPY' and
      (i.repair_at is null or i.repair_at<last_close or
        (i.repair_attempts<2 and i.repair_at<now()-interval '30 minutes'));
  if missing is null or cardinality(missing)>30 then return 0; end if;
  if exists(select from wzy_private.input i join net._http_response r
    on r.id in (i.repair_id,i.backup_id)
    where i.repair_at>now()-interval '30 minutes' and r.status_code in (401,403,429)) then return 0; end if;
  for item in select ticker from wzy_private.input where day=d and (ticker='SPY' or ticker=any(missing)) order by ticker
  loop
    update wzy_private.input set repair_at=now(),repair_attempts=case when repair_at>=last_close
      then repair_attempts+1 else 1 end,
      repair_id=net.http_get(url=>'https://query1.finance.yahoo.com/v8/finance/chart/'||
        replace(item.ticker,'.','-')||'?interval=1d&period1='||
        extract(epoch from (lo::timestamp at time zone 'America/New_York'))::bigint||
        '&period2='||extract(epoch from ((d+1)::timestamp at time zone 'America/New_York'))::bigint||
        '&events=splits&includePrePost=false',timeout_milliseconds=>12000),
      backup_id=case when item.ticker<>'SPY' and reason='MISSING_CLOSE' and item.ticker ~ '^[A-Z]{1,6}$' then
        net.http_get(url=>'https://stockanalysis.com/api/symbol/s/'||item.ticker||'/history?range=1M',
        timeout_milliseconds=>12000) end
      where ticker=item.ticker;
    n:=n+1;
  end loop;
  return n;
end;
$$;
revoke all on function wzy_private.repair_close() from public,anon,authenticated;

-- Extend the same private bridge the scheduler already uses. Never expose
-- request ids, token headers, arbitrary network replies or client input URLs.
create or replace function wzy_private.close_inputs(target date,offset_rows int)
returns table(ticker text,payload jsonb)
language sql stable security definer set search_path='' as $$
  select i.ticker, case when r.status_code=200 then wzy_private.safe_json(r.content,500000) ||
    case when b.status_code=200 then jsonb_build_object('secondary',jsonb_build_object('requested',i.ticker,'stockAnalysis',wzy_private.safe_json(b.content,100000)))
         else '{}'::jsonb end end
  from wzy_private.input i join public.market_sessions s on s.session_date=i.day
  left join net._http_response r on r.id=case when i.repair_at>s.closes_at then i.repair_id else i.request_id end
  left join net._http_response b on b.id=i.backup_id and i.repair_at>s.closes_at
  where i.day=target and offset_rows between 0 and 617 order by i.ticker limit 20 offset greatest(0,offset_rows)
$$;
revoke all on function wzy_private.close_inputs(date,int) from public,anon,authenticated;
grant execute on function wzy_private.close_inputs(date,int) to service_role;
