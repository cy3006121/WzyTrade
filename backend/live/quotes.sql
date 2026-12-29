create table if not exists wzy_private.quotes (
  batch int primary key, sent_at timestamptz not null, request_id bigint not null
);
alter table wzy_private.quotes add column if not exists cycle timestamptz;
alter table wzy_private.quotes add column if not exists attempt int not null default 1;
alter table wzy_private.quotes enable row level security;
revoke all on wzy_private.quotes from public, anon, authenticated;

create or replace function wzy_private.spark(body text) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(rows)='array' then rows else '[]'::jsonb end
  from (select wzy_private.safe_json(body,1000000)#>'{spark,result}' as rows) s
$$;
revoke all on function wzy_private.spark(text) from public, anon, authenticated;

-- 31 batches over three waves (11,10,10) with a selective repair wave.
-- Back off after a 429 and never merge samples from different cycles.
create or replace function wzy_private.refresh_quotes() returns int
language plpgsql set search_path = '' as $$
declare
  n int;
  phase int:=extract(minute from now())::int%5;
  current_cycle timestamptz:=date_trunc('minute',now())-make_interval(mins=>phase);
  opening timestamptz;
  closing timestamptz;
  fresh_from timestamptz;
begin
  if phase=4 or not pg_try_advisory_xact_lock(617,5) then return 0; end if;
  select opens_at,closes_at into opening,closing from public.market_sessions
    where current_cycle between opens_at and closes_at+interval '15 minutes';
  if opening is null then return 0; end if;
  -- The repair wave is at minute 3 but the published snapshot is at
  -- minute 4. Include the observed dispatch latency (under five seconds).
  -- Never age a regular-session trade past the exchange close, or allow
  -- a quote that has not yet occurred. The worker rechecks actual age.
  fresh_from:=greatest(opening,least(current_cycle+interval '4 minutes 5 seconds',closing)-interval '15 minutes');
  if exists(select from wzy_private.quotes q join net._http_response r on q.request_id=r.id
    where r.status_code=429 and q.sent_at>now()-interval '30 minutes') then return 0; end if;
  with batches as (
    select slot,string_agg(replace(ticker,'.','-'),'%2C' order by ticker collate "C") names,count(*) expected
    from (select ticker,(row_number() over (order by ticker collate "C")-1)/20 slot
      from wzy_private.input where ticker<>'SPY') t group by slot
  ), due as (
    select b.slot,b.names,case when q.cycle=current_cycle then 2 else 1 end attempt
    from batches b left join wzy_private.quotes q on b.slot=q.batch
    left join net._http_response r on r.id=q.request_id
    where (phase=b.slot%3 and q.cycle is distinct from current_cycle)
      or (phase=3 and (q.cycle is distinct from current_cycle or
        (q.attempt=1 and q.sent_at<=now()-interval '20 seconds' and
         (r.status_code is distinct from 200 or r.timed_out or
           b.expected<>(select count(distinct v->>'symbol') from jsonb_array_elements(wzy_private.spark(r.content)) v
             where v->>'symbol'=any(string_to_array(b.names,'%2C'))
             and v->>'symbol'=v#>>'{response,0,meta,symbol}'
             and v#>'{response,0,meta,regularMarketPrice}'>'0'::jsonb
             and v#>'{response,0,meta,previousClose}'>'0'::jsonb
             and jsonb_typeof(v#>'{response,0,meta,regularMarketPrice}')='number'
             and jsonb_typeof(v#>'{response,0,meta,previousClose}')='number'
             and v#>>'{response,0,meta,regularMarketTime}' ~ '^[0-9]{10}$'
             and v#>>'{response,0,meta,regularMarketTime}' between
               extract(epoch from fresh_from)::bigint::text and
               extract(epoch from least(now(),closing+interval '5 minutes'))::bigint::text)))))
    -- Missing waves and transport failures have priority over aging rows.
    order by (q.cycle is distinct from current_cycle or r.status_code is distinct from 200 or
      coalesce(r.timed_out,false)) desc,b.slot limit 11
  )
  insert into wzy_private.quotes(batch,sent_at,request_id,cycle,attempt)
    select slot,now(),net.http_get(url=>'https://query1.finance.yahoo.com/v7/finance/spark?interval=5m&range=1d&symbols='||
      names,timeout_milliseconds=>10000),current_cycle,attempt from due
    on conflict(batch) do update set sent_at=excluded.sent_at,request_id=excluded.request_id,
      cycle=excluded.cycle,attempt=excluded.attempt;
  get diagnostics n=row_count;
  return n;
end;
$$;
revoke all on function wzy_private.refresh_quotes() from public, anon, authenticated;

create or replace function wzy_private.quote_inputs()
returns table(symbol text, meta jsonb)
language sql stable security definer set search_path = '' as $$
  select v->>'symbol',v#>'{response,0,meta}'
  from wzy_private.quotes q join net._http_response r on r.id=q.request_id
  cross join lateral jsonb_array_elements(wzy_private.spark(r.content)) v
  where r.status_code=200 and q.cycle=date_trunc('minute',now())-make_interval(mins=>extract(minute from now())::int%5)
    and case when jsonb_typeof(v->'response')='array' then jsonb_array_length(v->'response')=1 else false end
    and not exists(select from wzy_private.quotes b join net._http_response h on h.id=b.request_id
      where h.status_code=429 and b.sent_at>now()-interval '30 minutes')
$$;
create or replace function public.wzy_quote_inputs()
returns table(symbol text, meta jsonb) language sql stable security invoker set search_path = '' as $$
  select * from wzy_private.quote_inputs()
$$;
revoke all on function public.wzy_quote_inputs(),wzy_private.quote_inputs() from public, anon, authenticated;
grant execute on function public.wzy_quote_inputs(),wzy_private.quote_inputs() to service_role;

create or replace function wzy_private.rate_limited()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from wzy_private.quotes q join net._http_response r on r.id=q.request_id
    where r.status_code=429 and q.sent_at>now()-interval '30 minutes')
    or exists(select from wzy_private.input i join net._http_response r on r.id=i.request_id
    where r.status_code=429 and i.sent_at>now()-interval '30 minutes')
$$;
create or replace function public.wzy_rate_limited()
returns boolean language sql stable security invoker set search_path = '' as $$
  select wzy_private.rate_limited()
$$;
revoke all on function public.wzy_rate_limited(),wzy_private.rate_limited() from public, anon, authenticated;
grant execute on function public.wzy_rate_limited(),wzy_private.rate_limited() to service_role;
