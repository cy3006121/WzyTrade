-- One atomic database switch for 2026-12-29. Run only after the external
-- acceptance, reviewed PR merge, deployed Pages and predeployed wzy-live-v27
-- have been verified. The external release process owns these prerequisites.
-- Embedded SQL uses PR 9d1ab15ac887c292177ace4281e5ada1823ebeb8 verbatim,
-- with just the two reviewed Edge Function URL suffixes changed.
-- No request, credentials, new schedule names or public data writes here.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '12s';
set local timezone = 'UTC';
do $activate$
declare
  observed record;
  saved_ids bigint[];
  busy boolean;
  check_sql constant text := $review$
with wanted(label,old_spec,new_spec,body_sha256) as (values
  ('wzy-stage-close','* 0-8,17-23 * * *','* 0-1,17-23 * * *','6c2288f6af2f67ebd2a19b589b8315534bce3aafa5f415b4808c6591f3b0c67d'),
  ('wzy-market-input','*/5 13-21 * * 1-5','* 13-21 * * 1-5','6650dac201d00b43328b73af5fc4032889501cc1e74b8769febd6199590f8e12'),
  ('wzy-market-publish','1-59/5 13-21 * * 1-5','4-59/5 13-21 * * 1-5','2db9b36660a58dc2b0682d439702f2e668af458c20cd6ee62ebfd4e77443c552'),
  ('wzy-horizons-publish','*/10 0-8,17-23 * * *','*/10 0-2,17-23 * * *','47db77374abe931a37a90499745225cf3ca720258d39a7d9b4d79b825a63193f')
), inventory as (
  select w.*,j.jobid,j.active,j.username,j.database,j.schedule,j.command
  from wanted w left join cron.job j on j.jobname=w.label
), job_summary as (
  select count(jobid) as matched,
    count(distinct label) filter (where jobid is not null and active and username=current_user and database=current_database()) as attached,
    count(*) filter (where schedule=old_spec and
      case label
        when 'wzy-market-input' then command like '%wzy_private.refresh_quotes()%'
        when 'wzy-stage-close' then command like '%wzy_private.stage()%'
        else command like '%/functions/v1/wzy-live''%' and command not like '%/functions/v1/wzy-live-v27%'
      end) as v24,
    count(*) filter (where schedule=new_spec and encode(sha256(convert_to(command,'UTF8')),'hex')=body_sha256) as v27,
    array_agg(jobid order by label) as job_ids,
    jsonb_object_agg(label,jsonb_build_object('active',active,'schedule',schedule,
      'command_matches_v27',encode(sha256(convert_to(command,'UTF8')),'hex')=body_sha256)) as jobs
  from inventory
), universe as (
  select count(*) as inputs,
    encode(sha256(convert_to(string_agg(ticker,',' order by ticker collate "C"),'UTF8')),'hex')='bd067ee051e3f636958a83fca632e15c9338abdebaff1a7766589788e0aa8ab7' as symbols_ok
  from wzy_private.input
), days as (
  select count(*) filter (where session_date='2026-12-29' and opens_at='2026-12-29 14:30:00+00'
    and closes_at='2026-12-29 21:00:00+00')=1
    and count(distinct session_date) filter (where session_date<='2026-12-29')>=253
    and count(*) filter (where session_date>'2026-12-29' and opens_at<closes_at)>0 as calendar_ok
  from public.market_sessions
), signatures(sig,privileged,rpc) as (values
  ('public.wzy_live_start(text,date)',false,true),
  ('public.wzy_live_finish(bigint,text,text,integer[],text[])',false,true),
  ('public.wzy_close_review(date,jsonb)',false,true),
  ('public.wzy_rate_limited()',false,true),
  ('public.wzy_quote_inputs()',false,true),
  ('public.wzy_close_inputs(date,integer)',false,true),
  ('wzy_private.close_inputs(date,integer)',true,true),
  ('wzy_private.quote_inputs()',true,true),
  ('wzy_private.rate_limited()',true,true),
  ('wzy_private.spark(text)',false,false),
  ('wzy_private.safe_json(text,integer)',false,false),
  ('wzy_private.stage()',false,false),
  ('wzy_private.refresh_quotes()',false,false)
), rpc_summary as (
  select count(p.oid) as routine_count, coalesce(bool_and(p.oid is not null
    and p.prosecdef=s.privileged
    and not has_function_privilege('anon',p.oid,'EXECUTE')
    and not has_function_privilege('authenticated',p.oid,'EXECUTE')
    and (not s.rpc or has_function_privilege('service_role',p.oid,'EXECUTE'))),false) as functions_ok
  from signatures s left join pg_proc p on p.oid=to_regprocedure(s.sig)
), protections as (
  select count(*)=3 and coalesce(bool_and(c.relrowsecurity
    and not has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    and not has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
    and not has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,REFERENCES')),false)
    and not has_schema_privilege('anon','wzy_private','USAGE')
    and not has_schema_privilege('authenticated','wzy_private','USAGE')
    and has_schema_privilege('service_role','wzy_private','USAGE') as rls_ok
  from pg_class c where c.relnamespace='wzy_private'::regnamespace and c.relkind='r'
    and c.relname in ('input','quotes','runs')
), powers as (
  select (select rolbypassrls or rolsuper from pg_roles where rolname='service_role')
    and has_column_privilege('service_role','wzy_private.input','ticker','SELECT')
    and has_column_privilege('service_role','wzy_private.input','day','SELECT')
    and exists(select from pg_attribute a where a.attrelid='wzy_private.input'::regclass
      and a.attname='reason' and not a.attisdropped
      and has_column_privilege('service_role',a.attrelid,a.attnum,'SELECT')
      and has_column_privilege('service_role',a.attrelid,a.attnum,'UPDATE'))
    and has_table_privilege('service_role',to_regclass('wzy_private.runs'),'SELECT')
    and has_table_privilege('service_role',to_regclass('wzy_private.runs'),'INSERT')
    and has_table_privilege('service_role',to_regclass('wzy_private.runs'),'UPDATE') as writer_ok
), routing as (
  select count(*)=0 as no_other_writers from cron.job j
  where j.active and coalesce(j.jobname,'') not in (select label from wanted)
    and ((j.command like '%net.http_post%' and (j.command like '%/functions/v1/wzy-live''%' or j.command like '%/functions/v1/wzy-live-v27''%'))
      or j.command like '%wzy_private.refresh_quotes()%' or j.command like '%wzy_private.stage()%')
)
select ts as database_time,ts >= timestamptz '2026-12-29 15:19:00+00'
    and ts < timestamptz '2026-12-29 20:10:00+00'
    and (extract(minute from ts at time zone 'UTC')::int%5=3
      or (extract(minute from ts at time zone 'UTC')::int%5=4 and extract(second from ts)<45)) as activation_window,
  job_summary.*,universe.*,days.*,rpc_summary.*,protections.*,powers.*,routing.*
from job_summary,universe,days,rpc_summary,protections,powers,routing,
  (select clock_timestamp() as ts) as observed
$review$;
begin
  if not pg_try_advisory_xact_lock(617,253) or not pg_try_advisory_xact_lock(617,5)
     or not pg_try_advisory_xact_lock(617,617) then
    raise exception 'WZY_BUSY';
  end if;
  execute check_sql into observed;
  if not observed.activation_window then raise exception 'WZY_WINDOW'; end if;
  if not observed.calendar_ok then raise exception 'WZY_CALENDAR'; end if;
  if observed.matched<>4 or observed.attached<>4 or not observed.no_other_writers then
    raise exception 'WZY_JOB_SET';
  end if;
  if observed.inputs<>618 or observed.symbols_ok is not true then raise exception 'WZY_UNIVERSE'; end if;
  if observed.v27=4 then
    if not observed.rls_ok or observed.writer_ok is not true or not observed.functions_ok
      or observed.routine_count<>13 then raise exception 'WZY_CONFLICT'; end if;
    raise notice 'WZY_ALREADY_ACTIVE';
    return;
  end if;
  if observed.v24<>4 then raise exception 'WZY_LEGACY_JOBS'; end if;
  saved_ids:=observed.job_ids;
  -- Old market publish starts at HH:x1 or HH:x6 and has a 45 second
  -- timeout. Also refuse a late dispatch, running SQL or a queued POST.
  if exists(select from cron.job_run_details d where d.jobid=any(saved_ids)
    and (d.end_time is null and d.start_time>clock_timestamp()-interval '4 minutes'
      or d.jobid=(select jobid from cron.job where jobname='wzy-market-publish')
        and d.end_time>clock_timestamp()-interval '60 seconds'))
    then raise exception 'WZY_DISPATCH_IN_FLIGHT'; end if;
  if to_regclass('net.http_request_queue') is not null then
    select exists(select from net.http_request_queue where url like '%/functions/v1/wzy-live'
      or url like '%/functions/v1/wzy-live-v27') into busy;
    if busy then raise exception 'WZY_QUEUED_POST'; end if;
  end if;
  if to_regclass('wzy_private.runs') is not null then
    select exists(select from wzy_private.runs where status='pending'
       and started_at > clock_timestamp()-interval '3 minutes') into busy;
    if busy then raise exception 'WZY_PENDING'; end if;
  end if;

  -- All dynamic statements are constant reviewed SQL. No interpolation
  -- of database values, download URLs, tokens, or caller-provided text.
  execute $generated_queue$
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
insert into wzy_private.input(ticker) select unnest(array['A','AAOI','AAPL','ABBV','ABNB','ABT','ACGL','ACHR','ACLS','ACN','ADBE','ADI','ADM','ADP','ADSK','AEE','AEM','AEP','AFL','AFRM','AIG','AIZ','AJG','AKAM','ALAB','ALB','ALGN','ALL','ALLE','AMAT','AMCR','AMD','AME','AMGN','AMKR','AMP','AMT','AMZN','ANET','AON','AOS','APA','APD','APH','APLD','APO','APP','APTV','ARE','ARES','ARM','ASML','ASTS','ASX','ATO','AVGO','AVY','AWK','AXON','AXP','AZN','AZO','BA','BABA','BAC','BALL','BAX','BBVA','BBY','BDX','BE','BEN','BF.B','BG','BHP','BIDU','BIIB','BILI','BIRK','BKNG','BKR','BLK','BMY','BNTX','BNY','BP','BR','BRK.B','BRO','BROS','BSX','BX','BXP','C','CAH','CARR','CASY','CAT','CAVA','CB','CBOE','CBRE','CCI','CCJ','CCL','CDNS','CDW','CEG','CELH','CF','CFG','CHD','CHRW','CHTR','CHWY','CI','CIEN','CINF','CL','CLX','CMCSA','CME','CMG','CMI','CMS','CNC','CNP','COF','COHR','COIN','COO','COP','COR','CORZ','COST','CPAY','CPRT','CPT','CRDO','CRH','CRL','CRM','CRWD','CRWV','CSCO','CSGP','CSX','CTAS','CTSH','CVNA','CVS','CVX','D','DAL','DASH','DB','DD','DDOG','DE','DECK','DELL','DG','DGX','DHI','DHR','DIS','DKNG','DLR','DLTR','DOC','DOCU','DOV','DOW','DPZ','DRI','DTE','DUK','DUOL','DVA','DVN','DXCM','EBAY','ECHO','ECL','ED','EFX','EG','EIX','EL','ELV','EME','EMR','ENPH','EOG','EQIX','EQT','ERIC','ERIE','ES','ESS','ETN','ETR','EVRG','EW','EXC','EXE','EXPD','EXPE','EXR','F','FANG','FAST','FCX','FDS','FDX','FDXF','FE','FERG','FFIV','FICO','FIS','FISV','FITB','FIX','FLEX','FLNC','FN','FOX','FOXA','FRT','FSLR','FTNT','FTV','GD','GDDY','GE','GEHC','GEN','GEV','GILD','GIS','GL','GLW','GM','GNRC','GOLD','GOOG','GOOGL','GPC','GPN','GRAB','GRMN','GS','GSK','GTLB','GWW','HAL','HAS','HBAN','HCA','HD','HDB','HIG','HII','HIMS','HIMX','HLT','HMC','HON','HONA','HOOD','HPE','HPQ','HRL','HSBC','HSIC','HST','HSY','HUBB','HUM','HWM','IBKR','IBM','ICE','IDXX','IEX','IFF','ILMN','INCY','INFY','ING','INTC','INTU','INVH','IONQ','IP','IQV','IR','IREN','IRM','ISRG','IT','ITW','IVZ','J','JBHT','JBL','JCI','JD','JKHY','JNJ','JOBY','JPM','KDP','KEY','KEYS','KHC','KIM','KKR','KLAC','KMB','KMI','KO','KR','L','LCID','LDOS','LEN','LEU','LH','LHX','LI','LII','LIN','LITE','LLY','LMT','LNT','LOW','LRCX','LSCC','LULU','LUNR','LUV','LVS','LYB','LYV','MA','MAA','MAR','MAS','MCD','MCHP','MCK','MCO','MDB','MDLZ','MDT','MELI','MET','META','MGM','MKC','MLM','MMM','MNST','MO','MOS','MPC','MPWR','MRK','MRNA','MRSH','MRVL','MS','MSCI','MSFT','MSI','MTB','MTD','MU','NBIS','NCLH','NDAQ','NDSN','NEE','NEM','NET','NFLX','NI','NIO','NKE','NOC','NOK','NOW','NRG','NSC','NTAP','NTES','NTRS','NU','NUE','NVDA','NVO','NVR','NWS','NWSA','NXPI','O','ODFL','OKE','OKLO','OKTA','OMC','ON','ORCL','ORLY','OTIS','OXY','P','PANW','PATH','PAYX','PBR','PCAR','PCG','PDD','PEG','PEP','PFE','PFG','PG','PGR','PH','PHM','PINS','PKG','PLD','PLTR','PLUG','PM','PNC','PNR','PNW','PODD','PPG','PPL','PRU','PSA','PSX','PTC','PWR','PYPL','Q','QBTS','QCOM','QUBT','RACE','RCL','RDDT','RDW','REG','REGN','RF','RGTI','RIO','RIVN','RJF','RKLB','RKT','RL','RMBS','RMD','ROK','ROL','ROP','ROST','RSG','RTX','RVTY','SAN','SANM','SAP','SBAC','SBUX','SCHW','SE','SHEL','SHOP','SHW','SIMO','SJM','SKYD','SLB','SMCI','SMR','SN','SNA','SNAP','SNDK','SNOW','SNPS','SNY','SO','SOFI','SOLV','SONY','SPG','SPGI','SPOT','SRE','STE','STLA','STLD','STM','STT','STX','STZ','SW','SWK','SWKS','SYF','SYK','SYY','T','TAK','TDG','TDY','TEL','TEM','TER','TEVA','TFC','TGT','TJX','TKO','TM','TME','TMO','TMUS','TOST','TPL','TPR','TRGP','TRMB','TROW','TRV','TSCO','TSLA','TSM','TSN','TT','TTE','TTWO','TWLO','TXN','TXT','TYL','UAL','UBER','UBS','UDR','UEC','UHS','ULTA','UMC','UNH','UNP','UPS','UPST','URI','USB','V','VALE','VEEV','VICI','VLO','VLTO','VMC','VMRK','VRSK','VRSN','VRT','VRTX','VST','VTR','VTRS','VYLR','VZ','WAB','WAT','WDAY','WDC','WEC','WELL','WFC','WIT','WM','WMB','WMT','WPM','WRB','WSM','WST','WTW','WY','WYNN','XEL','XOM','XPEV','XYL','XYZ','YUM','ZBH','ZBRA','ZS','ZTS','SPY'])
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
$generated_queue$;
  execute $quotes$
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
begin
  if phase=4 or not pg_try_advisory_xact_lock(617,5) then return 0; end if;
  select opens_at,closes_at into opening,closing from public.market_sessions
    where current_cycle between opens_at and closes_at+interval '15 minutes';
  if opening is null then return 0; end if;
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
               extract(epoch from greatest(opening,least(now(),closing)-interval '15 minutes'))::bigint::text and
               extract(epoch from least(now(),closing+interval '5 minutes'))::bigint::text)))))
    order by b.slot limit 11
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
$quotes$;
  execute $stage_jobs$
-- Retry missing and rejected documents even after a partial first release.
-- All reads and revisions finish within pg_net's six-hour retention budget.
select cron.schedule('wzy-stage-close','* 0-1,17-23 * * *',$job$
  select wzy_private.stage() from public.market_sessions s
  where now() between s.closes_at+interval '45 minutes' and s.closes_at+interval '4 hours'
    and exists(select from wzy_private.input i where i.day is distinct from s.session_date
      or (i.attempts<3 and i.sent_at<now()-interval '12 minutes'));
$job$);
$stage_jobs$;
  execute $publish_jobs$
-- All times are UTC wake-up windows, not assumptions about EDT/EST.
-- Each invocation must match the official session calendar.
select cron.schedule('wzy-market-input','* 13-21 * * 1-5',$job$
  select wzy_private.refresh_quotes() from public.market_sessions
    where now() between opens_at and closes_at+interval '19 minutes'
      and extract(minute from now())::int%5<4;
$job$);
select cron.schedule('wzy-market-publish','4-59/5 13-21 * * 1-5',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live-v27',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"market"}'::jsonb,timeout_milliseconds=>45000)
  from public.market_sessions where now() between opens_at and closes_at+interval '20 minutes';
$job$);
select cron.schedule('wzy-horizons-publish','*/10 0-2,17-23 * * *',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live-v27',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"close"}'::jsonb,timeout_milliseconds=>90000)
  from public.market_sessions s where now() between s.closes_at+interval '55 minutes' and s.closes_at+interval '5 hours'
    and not exists(select from wzy_private.runs p where p.mode='close' and p.target=s.session_date
      and p.status in ('ok','degraded') and p.started_at>(select max(sent_at) from wzy_private.input))
    and not exists(select from wzy_private.input i where i.day=s.session_date and i.sent_at>now()-interval '30 seconds');
$job$);
$publish_jobs$;
  execute check_sql into observed;
  if not observed.activation_window then raise exception 'WZY_WINDOW_ENDED'; end if;
  if observed.v27<>4 or observed.attached<>4 or observed.matched<>4 or not observed.no_other_writers
    or observed.job_ids is distinct from saved_ids or observed.inputs<>618 or observed.symbols_ok is not true
    or observed.rls_ok is not true or observed.writer_ok is not true or observed.functions_ok is not true
    or observed.routine_count<>13 then raise exception 'WZY_POSTCHECK'; end if;
  perform pg_notify('pgrst','reload schema');
  raise notice 'WZY_ACTIVATED';
end;
$activate$;
commit;
