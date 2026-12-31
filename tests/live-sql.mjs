// Optional local PostgreSQL integration test. No network, credentials, API
// calls, market data or connections to production. See backend/live/README.
import {PGlite} from '../scratchpad/pg-lab/node_modules/@electric-sql/pglite/dist/index.js';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import universe from '../research/universe.json' with {type:'json'};

test('SQL scheduling, role grants, repair and retention boundaries',async()=>{
  const db=new PGlite();
  try{
    const execute=sql=>db.exec(sql);
    const first=async(sql,p)=> (await db.query(sql,p)).rows[0];
    const at=iso=>db.query('update public.test_clock set stamp=$1',[iso]);
    await execute(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create table public.test_clock(stamp timestamptz);
      insert into public.test_clock values('2026-12-18T14:30:00Z');
      create function public.fixture_clock() returns timestamptz language sql stable security definer as $$
        select stamp from public.test_clock $$;
      create table public.market_sessions(session_date date,opens_at timestamptz,closes_at timestamptz);
      create schema net;
      create table net._http_response(id bigint generated always as identity primary key,status_code int,content text,timed_out boolean default false);
      create function net.http_get(url text, timeout_milliseconds int) returns bigint language plpgsql as $$
      declare rid bigint; doc text:='{}';
      begin
        if url like '%spark%' then
          select jsonb_build_object('spark',jsonb_build_object('result',jsonb_agg(
            jsonb_build_object('symbol',s,'response',jsonb_build_array(jsonb_build_object('meta',
              jsonb_build_object('symbol',s,'regularMarketPrice',2,'previousClose',1,
                'regularMarketTime',extract(epoch from public.fixture_clock())::bigint)))))))::text into doc
            from unnest(string_to_array(split_part(url,'symbols=',2),'%2C')) s;
        end if;
        insert into net._http_response(status_code,content) values(200,doc) returning id into rid;
        return rid;
      end $$;
      create table net.posted(mode text);
      create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns int
        language sql as $$ insert into net.posted values(body->>'mode');select 1 $$;
      create schema vault; create table vault.decrypted_secrets(name text,decrypted_secret text);
      create schema cron; create table cron.jobs(label text primary key,expression text,body text);
      create function cron.schedule(label text, expression text,body text) returns int language sql as $$
        insert into cron.jobs values(label,expression,body) on conflict(label) do nothing; select 1 $$;
    `);
    await db.query(`insert into public.market_sessions
      select d::date,(d||'T09:30:00')::timestamp at time zone 'America/New_York',
        (d||case when d='2026-11-27' then 'T13:00:00' else 'T16:00:00' end)::timestamp at time zone 'America/New_York'
      from unnest($1::text[]) d`,[universe.dates.slice(-260)]);
    for(let pass=0;pass<2;pass++)for(const name of ['scratchpad/queue','backend/live/quotes','backend/live/recovery','backend/live/analytics','backend/private-desk/boxes','backend/live/stage','backend/live/schedule']){
      const sql=readFileSync(name+'.sql','utf8').replace(/\b(now|clock_timestamp)\(\)/g,'public.fixture_clock()');
      await execute(sql);
    }
    const job=async label=>execute((await first('select body from cron.jobs where label=$1',[label])).body);
    assert.equal((await first('select count(*) n from wzy_private.input')).n,618);
    for(const role of ['anon','authenticated']){
      await execute('set role '+role);
      for(const sql of ['select * from public.wzy_quote_inputs()', "select * from public.wzy_close_inputs('2026-12-18',0)",
                        "select public.wzy_live_start('market','2026-12-18')", 'select wzy_private.repair_close()','select * from wzy_private.runs','select * from wzy_private.boxes',
                        "select * from public.wzy_reserve_push('2026-12-18')", "select public.wzy_exchange_box('read','ledger','a',0,null)"])
        await assert.rejects(first(sql),/permission denied/);
      await execute('reset role');
    }
    // Half-day closure and response-set freshness.
    await at('2026-11-27T18:30:00Z');
    await job('wzy-market-input');
    assert.equal((await first('select count(*) n from wzy_private.quotes')).n,0);
    await job('wzy-stage-close');
    assert.equal((await first('select count(*) n from wzy_private.input where attempts>0')).n,0);
    for(const [phase,n] of [[0,11],[1,21],[2,31]]){
      await at('2026-12-18T14:3'+phase+':00Z');
      await job('wzy-market-input');
      assert.equal((await first('select count(*) n from wzy_private.quotes')).n,n);
    }
    await execute(`update net._http_response set content='{' where id=(select request_id from wzy_private.quotes where batch=0)`);
    await execute(`update net._http_response set content=jsonb_set(content::jsonb,'{spark,result,0,response,0,meta,previousClose}','0')::text
        where id=(select request_id from wzy_private.quotes where batch=1);
      update net._http_response set content=jsonb_set(content::jsonb,'{spark,result,0,response,0,meta,regularMarketTime}','1000000000')::text
        where id=(select request_id from wzy_private.quotes where batch=2)`);
    await at('2026-12-18T14:33:00Z');
    await job('wzy-market-input');
    assert.equal((await first('select count(*) n from wzy_private.quotes where attempt=2')).n,3);
    await at('2026-12-18T14:34:00Z');
    await job('wzy-market-publish');
    assert.equal((await first('select mode from net.posted')).mode,'market');
    await execute('set role service_role');
    assert.equal((await first('select count(*) n from public.wzy_quote_inputs()')).n,617);
    await execute('reset role');
    await execute(`update net._http_response set status_code=429 where id=(select request_id from wzy_private.quotes where batch=0)`);
    await at('2026-12-18T14:35:00Z');
    assert.equal((await first('select public.wzy_rate_limited() limited')).limited,true);
    assert.equal((await first('select wzy_private.refresh_quotes() n')).n,0);
    assert.equal((await first('select count(*) n from public.wzy_quote_inputs()')).n,0);
    // A trade 14m18s old at repair crosses 15m before release. At the
    // conservative horizon the exact 15m boundary is still permissible.
    async function waves(prefix) {
      for(let i=0;i<3;i++){
        await at(prefix+i+':00Z');
        await job('wzy-market-input');
      }
    }
    async function moveTrade(batch,stamp){
      await db.query(`update net._http_response set content=jsonb_set(content::jsonb,
        '{spark,result,0,response,0,meta,regularMarketTime}',to_jsonb(extract(epoch from $2::timestamptz)::bigint))::text
        where id=(select request_id from wzy_private.quotes where batch=$1)`,[batch,stamp]);
    }
    await waves('2026-12-18T20:4');
    await moveTrade(0,'2026-12-18T20:28:42Z');
    await moveTrade(1,'2026-12-18T20:29:05Z');
    await moveTrade(2,'2026-12-18T20:29:04Z');
    await moveTrade(3,'2026-12-18T20:43:10Z');
    await at('2026-12-18T20:43:00Z');
    assert.equal((await first('select wzy_private.refresh_quotes() n')).n,3);
    const repairs=async()=> (await first('select array_agg(batch order by batch) slots from wzy_private.quotes where attempt=2')).slots;
    assert.deepEqual(await repairs(),[0,2,3]);
    assert.equal((await first('select wzy_private.refresh_quotes() n')).n,0);
    assert.equal((await first('select count(*) n from public.wzy_quote_inputs()')).n,617);
    // If there are too many repairs, cap them and keep the failed batch.
    await waves('2026-12-18T20:5');
    for(let i=0;i<12;i++)await moveTrade(i,'2026-12-18T20:38:42Z');
    await execute('update net._http_response set status_code=503 where id=(select request_id from wzy_private.quotes where batch=30)');
    await at('2026-12-18T20:53:00Z');
    assert.equal((await first('select wzy_private.refresh_quotes() n')).n,11);
    assert.deepEqual(await repairs(),[0,1,2,3,4,5,6,7,8,9,30]);
    // The clock is capped at the closing bell even in a later wave.
    await waves('2026-12-18T21:0');
    await moveTrade(0,'2026-12-18T20:45:00Z');
    await moveTrade(1,'2026-12-18T20:44:59Z');
    await at('2026-12-18T21:03:00Z');
    assert.equal((await first('select wzy_private.refresh_quotes() n')).n,1);
    assert.deepEqual(await repairs(),[1]);
    // A complete staging run and HTTP-200 semantic failure repair.
    for(let i=45;i<55;i++){
      await at('2026-12-18T21:'+i+':00Z');
      await job('wzy-stage-close');
    }
    assert.equal((await first('select count(*) n from wzy_private.input where attempts=1')).n,618);
    await at('2026-12-18T22:00:00Z');
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,1);
    const start="select public.wzy_live_start('close','2026-12-18') lease";
    const finish=id=>first("select public.wzy_live_finish($1,'degraded','REPAIR_NEEDED',array[616,613,612],array['A']) done",[id]);
    await execute('set role service_role');
    assert.equal((await first("select count(*) n from public.wzy_close_inputs('2026-12-18',0)")).n,20);
    const {lease}=await first(start);
    assert.equal(lease.attempts,1);
    assert.equal((await first(start)).lease,null);
    await first(`select public.wzy_close_review('2026-12-18','{"A":"STALE"}')`);
    assert.equal((await finish(lease.token)).done,true);
    await execute('reset role');
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,1);
    // The public close stays up during a derived-file outage. Limit
    // same-input retries to two extra attempts and reset on fresh data.
    await execute("update wzy_private.runs set reason='ANALYTICS_UNAVAILABLE' where mode='close' and target='2026-12-18'");
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,2);
    for(let i=0;i<2;i++){
      const retry=(await first(start)).lease;
      await first("select public.wzy_live_finish($1,'degraded','STUDY_UNAVAILABLE',array[616],array[]::text[])",[retry.token]);
    }
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,2);
    await execute('set role service_role');
    const exchange=async(action,box,revision,packet=null)=> (await first('select public.wzy_exchange_box($1,$2,$3,$4,$5) data',
      [action,box,'f'.repeat(64),revision,packet])).data;
    const packet={iv:'a'.repeat(16),data:'b'.repeat(48)};
    assert.equal((await exchange('read','ledger',0)).state,'absent');
    assert.equal((await exchange('put','ledger',0,{...packet,trades:[]})).state,'invalid');
    assert.equal((await exchange('put','ledger',0,packet)).revision,1);
    assert.deepEqual((await exchange('read','ledger',0)).packet,packet);
    assert.equal((await exchange('put','ledger',0,packet)).state,'conflict');
    assert.equal((await exchange('put','ledger',1,packet)).state,'busy');
    assert.equal((await exchange('read','push',0)).state,'absent');
    assert.equal((await exchange('put','push',0,packet)).revision,1);
    assert.equal((await exchange('read','push',0)).packet,null);
    const reserve=async()=>first("select count(*) n from public.wzy_reserve_push('2026-12-18')");
    await execute('reset role');
    assert.equal((await first("select count(*) n from net.posted where mode='dispatch'")).n,0);
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='dispatch'")).n,1);
    await execute('set role service_role');
    assert.equal((await reserve()).n,1);
    assert.equal((await reserve()).n,0);
    const done=async rev=>first("select public.wzy_finish_push($1,$2,'2026-12-18','processed',$3) done",['f'.repeat(64),rev,packet]);
    assert.equal((await done(99)).done,false);
    assert.equal((await done(1)).done,true);
    assert.equal((await reserve()).n,0);
    await execute('reset role');
    await at('2026-12-18T22:02:00Z');
    await execute('set role service_role');
    assert.equal((await exchange('put','ledger',1,packet)).revision,2);
    assert.equal((await exchange('remove','ledger',1)).state,'conflict');
    assert.equal((await exchange('remove','ledger',2)).state,'removed');
    assert.equal((await exchange('read','ledger',0)).state,'absent');
    assert.equal((await exchange('remove','push',1)).state,'removed');
    await execute('reset role');
    assert.equal((await first('select wzy_private.stage() n')).n,1);
    assert.equal((await first("select attempts from wzy_private.input where ticker='A'")).attempts,2);
    await at('2026-12-18T22:10:00Z');
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,3);
    const pending=(await first(start)).lease;
    await at('2026-12-18T22:14:00Z');
    const resumed=(await first(start)).lease;
    assert.equal(resumed.attempts,5);
    assert.equal((await finish(resumed.token)).done,true);
    assert.equal((await first('select reason from wzy_private.runs where id=$1',[pending.token])).reason,'WORKER_TIMEOUT');
    await at('2026-12-19T03:00:01Z');
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='close'")).n,3);
    await execute("insert into public.market_sessions values ('2026-12-21','2026-12-21 14:30+00','2026-12-21 21:00+00')");
    await execute("update wzy_private.input set reason='MISSING_CLOSE' where ticker='A'");
    await at('2026-12-19T11:02:00Z');
    await job('wzy-stage-close');
    const staged=async()=>first('select count(repair_id) n,count(backup_id) backups,max(repair_attempts) attempts from wzy_private.input');
    assert.deepEqual(await staged(),{n:2,backups:1,attempts:1});
    assert.equal((await first('select wzy_private.repair_close() n')).n,0);
    await at('2026-12-19T11:10:00Z');
    await job('wzy-horizons-publish');
    assert.equal((await first("select count(*) n from net.posted where mode='repair'")).n,1);
    assert.ok((await first("select payload from public.wzy_close_inputs('2026-12-18',0) where ticker='A'")).payload.secondary);
    await at('2026-12-19T12:02:00Z');
    await job('wzy-stage-close');
    assert.deepEqual(await staged(),{n:2,backups:1,attempts:2});
    await at('2026-12-19T13:02:00Z');
    assert.equal((await first('select wzy_private.repair_close() n')).n,0);
    const stageChart=async()=> (await first("select wzy_private.stage_analytics('2026-12-18') n")).n;
    assert.equal(await stageChart(),35);
    assert.equal(await stageChart(),0);
    await execute('set role service_role');
    assert.equal((await first("select count(*) n from public.wzy_analytics_inputs('2026-12-18',0)")).n,20);
    await execute('reset role');
    assert.equal((await first("select has_function_privilege('anon','public.wzy_analytics_inputs(date,int)','execute') ok")).ok,false);
    await at('2026-12-19T13:03:00Z');
    assert.equal(await stageChart(),35);
    await at('2026-12-21T14:30:00Z');
    assert.equal(await stageChart(),0);
    assert.equal((await first('select wzy_private.repair_close() n')).n,0);
  }finally{
    await db.close();
  }
});
