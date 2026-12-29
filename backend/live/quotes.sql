create table wzy_private.quotes (
  batch int primary key, sent_at timestamptz not null, request_id bigint not null
);
alter table wzy_private.quotes enable row level security;
revoke all on wzy_private.quotes from public, anon, authenticated;

-- Use the same pg_net transport as the existing daily feed. Group 20
-- symbols per request, stop the next cycles if the upstream throttles.
create function wzy_private.refresh_quotes() returns int
language plpgsql set search_path = '' as $$
declare n int;
begin
  if not pg_try_advisory_xact_lock(617,5) then return 0; end if;
  if exists(select from wzy_private.quotes q left join net._http_response r on q.request_id=r.id
    where q.sent_at>now()-interval '4 minutes' or
      (r.status_code=429 and q.sent_at>now()-interval '30 minutes')) then return 0; end if;
  insert into wzy_private.quotes(batch,sent_at,request_id)
    select slot,now(),net.http_get(url=>'https://query1.finance.yahoo.com/v7/finance/spark?interval=5m&range=1d&symbols='||
      string_agg(replace(ticker,'.','-'),'%2C' order by ticker collate "C"),timeout_milliseconds=>10000)
    from (select ticker,(row_number() over (order by ticker collate "C")-1)/20 slot
          from wzy_private.input where ticker<>'SPY') t group by slot
    on conflict(batch) do update set sent_at=excluded.sent_at,request_id=excluded.request_id;
  get diagnostics n=row_count;
  return n;
end;
$$;
revoke all on function wzy_private.refresh_quotes() from public, anon, authenticated;

create function public.wzy_quote_inputs()
returns table(symbol text, meta jsonb)
language sql stable security definer set search_path = '' as $$
  select v->>'symbol',v#>'{response,0,meta}'
  from wzy_private.quotes q join net._http_response r on r.id=q.request_id
  cross join lateral jsonb_array_elements(case when r.status_code=200
    and length(r.content)<1000000 and left(ltrim(r.content),1)='{'
    then r.content::jsonb#>'{spark,result}' else '[]'::jsonb end) v
  where q.sent_at>now()-interval '4 minutes' and jsonb_array_length(v->'response')=1
    and not exists(select from wzy_private.quotes b join net._http_response h on h.id=b.request_id where h.status_code=429)
$$;
revoke all on function public.wzy_quote_inputs() from public, anon, authenticated;
grant execute on function public.wzy_quote_inputs() to service_role;
