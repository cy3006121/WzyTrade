-- Read-only. No credentials, raw payloads or job commands in output.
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
  (select clock_timestamp() as ts) as observed;
