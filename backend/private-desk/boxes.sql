-- Encrypted envelopes only. The browser never calls PostgREST directly.
-- Run after backend/live/queue.sql. RLS denies every client role.
create table if not exists wzy_private.boxes(
  kind text not null check (kind in ('ledger','push')),
  owner_hash text not null check (owner_hash ~ '^[a-f0-9]{64}$'),
  revision bigint not null check (revision>=1),
  envelope jsonb not null check (jsonb_typeof(envelope)='object' and octet_length(envelope::text)<=200000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered date, attempt_date date, attempts integer not null default 0,
  reserved_to timestamptz,
  primary key(kind,owner_hash)
);
alter table wzy_private.boxes enable row level security;
revoke all on wzy_private.boxes from public,anon,authenticated,service_role;

-- All invocations require a hashed, 256-bit capability and the last revision
-- for a write. An out-of-date client must re-read before confirming.
create or replace function wzy_private.exchange_box(action text,box text,owner_id text,expected bigint,packet jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  row_data wzy_private.boxes%rowtype;
  rev bigint;
begin
  if action is null or action not in ('read','put','remove') or box is null or box not in ('ledger','push')
     or owner_id is null or owner_id !~ '^[0-9a-f]{64}$' or expected is null or expected<0 then
    return '{"state":"invalid"}'::jsonb;
  end if;
  if action<>'read' then perform pg_advisory_xact_lock(617,731); end if;
  select * into row_data from wzy_private.boxes where kind=box and owner_hash=owner_id;
  if action='read' then
    if row_data.revision is null then return '{"state":"absent","revision":0}'::jsonb; end if;
    return jsonb_build_object('state','ok','revision',row_data.revision,'updated',row_data.updated_at,
      'delivered',row_data.delivered,'packet',case when box='ledger' then row_data.envelope end);
  end if;
  if expected<>coalesce(row_data.revision,0) then return '{"state":"conflict"}'::jsonb; end if;
  if action='remove' then
    if expected<1 then return '{"state":"absent","revision":0}'::jsonb; end if;
    delete from wzy_private.boxes where kind=box and owner_hash=owner_id and revision=expected;
    return '{"state":"removed","revision":0}'::jsonb;
  end if;
  if packet is null or jsonb_typeof(packet)<>'object' or packet-'iv'-'data'<>'{}'::jsonb
     or not packet ?& array['iv','data'] or jsonb_typeof(packet->'iv')<>'string' or jsonb_typeof(packet->'data')<>'string'
     or (packet->>'iv') !~ '^[a-zA-Z0-9_-]{16}$' or length(packet->>'data')<24
     or (packet->>'data') !~ '^[a-zA-Z0-9_-]+$'
     or octet_length(packet::text)>(case when box='ledger' then 200000 else 16384 end) then
    return '{"state":"invalid"}'::jsonb;
  end if;
  if expected=0 and ((select count(*) from wzy_private.boxes where kind=box)>=512 or
      (select count(*) from wzy_private.boxes where created_at>now()-interval '10 minutes')>=40) then
    return '{"state":"capacity"}'::jsonb;
  end if;
  if row_data.updated_at>now()-interval '2 seconds' then return '{"state":"busy"}'::jsonb; end if;
  -- The user controls the only layout that is accepted. Monotonic revisions
  -- bind the encrypted payload to a single write and protect against stale edits.
  rev:=expected+1;
  insert into wzy_private.boxes(kind,owner_hash,revision,envelope)
    values(box,owner_id,rev,packet)
    on conflict(kind,owner_hash) do update set revision=excluded.revision,envelope=excluded.envelope,updated_at=now(),
      reserved_to=null,attempts=0,attempt_date=null;
  return jsonb_build_object('state','ok','revision',rev);
end;
$$;
revoke all on function wzy_private.exchange_box(text,text,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function wzy_private.exchange_box(text,text,text,bigint,jsonb) to service_role;
create or replace function public.wzy_exchange_box(action text,box text,owner_id text,expected bigint,packet jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select wzy_private.exchange_box(action,box,owner_id,expected,packet)
$$;
revoke all on function public.wzy_exchange_box(text,text,text,bigint,jsonb) from public,anon,authenticated;
grant execute on function public.wzy_exchange_box(text,text,text,bigint,jsonb) to service_role;

-- The dispatch worker can read only encrypted push subscriptions and can
-- reserve a given row at most three times per completed trading day.
create or replace function wzy_private.reserve_push(target date)
returns table(owner_id text,version bigint,packet jsonb)
language sql security definer set search_path='' as $$
  with pending as (
    select b.owner_hash from wzy_private.boxes b
    where b.kind='push' and (b.delivered is null or b.delivered<target)
      and (b.attempt_date is distinct from target or b.attempts<3)
      and (b.reserved_to is null or b.reserved_to<now())
      and exists(select from public.market_sessions s where s.session_date=target
        and now() between s.closes_at+interval '55 minutes' and s.closes_at+interval '5 hours')
      and exists(select from wzy_private.runs r where r.target=reserve_push.target
        and r.mode='close' and r.status in ('ok','degraded'))
    order by b.attempts,b.updated_at,b.owner_hash limit 24 for update of b skip locked
  )
  update wzy_private.boxes b set reserved_to=now()+interval '3 minutes',attempt_date=target,
    attempts=case when b.attempt_date=target then b.attempts+1 else 1 end
    from pending a where b.kind='push' and b.owner_hash=a.owner_hash
    returning b.owner_hash,b.revision,b.envelope
$$;
revoke all on function wzy_private.reserve_push(date) from public,anon,authenticated;
grant execute on function wzy_private.reserve_push(date) to service_role;
create or replace function public.wzy_reserve_push(target date)
returns table(owner_id text,version bigint,packet jsonb)
language sql security invoker set search_path='' as $$select * from wzy_private.reserve_push(target)$$;
revoke all on function public.wzy_reserve_push(date) from public,anon,authenticated;
grant execute on function public.wzy_reserve_push(date) to service_role;

create or replace function wzy_private.finish_push(owner_id text,expected bigint,target date,outcome text,packet jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if outcome='expired' then
    delete from wzy_private.boxes where kind='push' and owner_hash=owner_id and revision=expected
      and attempt_date=target and reserved_to>=now();
  elsif outcome='processed' and packet is not null and packet ?& array['iv','data']
    and octet_length(packet::text)<=16384 then
    update wzy_private.boxes set delivered=target,envelope=packet,reserved_to=null
      where kind='push' and owner_hash=owner_id and revision=expected and attempt_date=target and reserved_to>=now();
  else return false;
  end if;
  return found;
end;
$$;
revoke all on function wzy_private.finish_push(text,bigint,date,text,jsonb) from public,anon,authenticated;
grant execute on function wzy_private.finish_push(text,bigint,date,text,jsonb) to service_role;
create or replace function public.wzy_finish_push(owner_id text,expected bigint,target date,outcome text,packet jsonb)
returns boolean language sql security invoker set search_path='' as $$
  select wzy_private.finish_push(owner_id,expected,target,outcome,packet)
$$;
revoke all on function public.wzy_finish_push(text,bigint,date,text,jsonb) from public,anon,authenticated;
grant execute on function public.wzy_finish_push(text,bigint,date,text,jsonb) to service_role;
