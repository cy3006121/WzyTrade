-- Optional, operator-only recovery for the risk/candlestick aggregates if
-- the ordinary close batch expired. No separate recurring network requests.
create table if not exists wzy_private.analytics_requests(
  ticker text primary key,
  day date not null, sent_at timestamptz not null, request_id bigint not null
);
alter table wzy_private.analytics_requests enable row level security;
revoke all on wzy_private.analytics_requests from public,anon,authenticated;
create or replace function wzy_private.stage_analytics(target date) returns integer
language plpgsql security invoker set search_path='' as $$
declare
  lo date;
  item record;
  n integer:=0;
begin
  if not pg_try_advisory_xact_lock(617,632) then return 0; end if;
  if not exists(select from public.market_sessions s where s.session_date=target
      and now() between s.closes_at+interval '6 hours' and s.closes_at+interval '22 hours'
      and (select min(opens_at) from public.market_sessions where session_date>target)>now()+interval '30 minutes')
    or not exists(select from wzy_private.runs p where p.mode='close' and p.status in ('ok','degraded') and p.target=stage_analytics.target)
    or exists(select from wzy_private.runs where status='pending' and started_at>now()-interval '3 minutes')
    or wzy_private.rate_limited() or exists(select from wzy_private.analytics_requests
        where sent_at>now()-interval '35 seconds')
    or exists(select from wzy_private.analytics_requests a join net._http_response r on r.id=a.request_id
        where a.day=target and r.status_code in (401,403,429)) then return 0; end if;
  select session_date into lo from public.market_sessions where session_date<=target
    order by session_date desc offset 63 limit 1;
  if lo is null then return 0; end if;
  for item in select i.ticker from wzy_private.input i where i.day=target and i.ticker<>'SPY'
    and not exists(select from wzy_private.analytics_requests a where a.ticker=i.ticker and a.day=target)
    order by i.ticker limit 35
  loop
    insert into wzy_private.analytics_requests(ticker,day,sent_at,request_id)
    values(item.ticker,target,now(),net.http_get(url=>'https://query1.finance.yahoo.com/v8/finance/chart/'||
      replace(item.ticker,'.','-')||'?interval=1d&period1='||
      extract(epoch from (lo::timestamp at time zone 'America/New_York'))::bigint||
      '&period2='||extract(epoch from ((target+1)::timestamp at time zone 'America/New_York'))::bigint||
      '&events=splits&includePrePost=false',timeout_milliseconds=>12000))
    on conflict(ticker) do update set day=excluded.day, sent_at=excluded.sent_at, request_id=excluded.request_id;
    n:=n+1;
  end loop;
  return n;
end;
$$;
revoke all on function wzy_private.stage_analytics(date) from public,anon,authenticated,service_role;
create or replace function wzy_private.analytics_inputs(target date,offset_rows int)
returns table(ticker text,payload jsonb)
language sql stable security definer set search_path='' as $$
  select i.ticker,case when r.status_code=200 then wzy_private.safe_json(r.content,250000) end
  from wzy_private.analytics_requests i left join net._http_response r on r.id=i.request_id
  where i.day=target and offset_rows between 0 and 616 order by i.ticker limit 20 offset greatest(0,offset_rows)
$$;
revoke all on function wzy_private.analytics_inputs(date,int) from public,anon,authenticated;
grant execute on function wzy_private.analytics_inputs(date,int) to service_role;
create or replace function public.wzy_analytics_inputs(target date,offset_rows int)
returns table(ticker text,payload jsonb)
language sql stable security invoker set search_path='' as $$
  select * from wzy_private.analytics_inputs(target,offset_rows)
$$;
revoke all on function public.wzy_analytics_inputs(date,int) from public,anon,authenticated;
grant execute on function public.wzy_analytics_inputs(date,int) to service_role;
