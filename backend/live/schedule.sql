-- All times are UTC wake-up windows, not assumptions about EDT/EST.
-- Each invocation must match the official session calendar.
select cron.schedule('wzy-market-input','* 13-21 * * 1-5',$job$
  select wzy_private.refresh_quotes() from public.market_sessions
    where now() between opens_at and closes_at+interval '19 minutes'
      and extract(minute from now())::int%5<4;
$job$);
select cron.schedule('wzy-market-publish','4-59/5 13-21 * * 1-5',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live-v28',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"market"}'::jsonb,timeout_milliseconds=>45000)
  from public.market_sessions where now() between opens_at and closes_at+interval '20 minutes';
$job$);
select cron.schedule('wzy-horizons-publish','*/10 0-2,11-12,17-23 * * *',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live-v28',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"close"}'::jsonb,timeout_milliseconds=>90000)
  from public.market_sessions s where now() between s.closes_at+interval '55 minutes' and s.closes_at+interval '5 hours'
    and not exists(select from wzy_private.runs p where p.mode='close' and p.target=s.session_date
      and p.status in ('ok','degraded') and p.started_at>(select max(sent_at) from wzy_private.input))
    and not exists(select from wzy_private.input i where i.day=s.session_date and i.sent_at>now()-interval '30 seconds');
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live-v28',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"repair"}'::jsonb,timeout_milliseconds=>90000)
  from public.market_sessions s
  where now() between s.closes_at+interval '6 hours' and s.closes_at+interval '22 hours'
    and (select min(opens_at) from public.market_sessions where session_date>s.session_date)>now()+interval '15 minutes'
    and exists(select from wzy_private.input i where i.day=s.session_date and i.ticker='SPY'
      and i.repair_at between now()-interval '25 minutes' and now()-interval '1 minute'
      and not exists(select from wzy_private.runs p where p.mode='close' and p.target=s.session_date
        and p.status in ('ok','degraded') and p.started_at>i.repair_at))
    and not exists(select from wzy_private.runs p where p.mode='close' and p.target=s.session_date
      and p.status='pending' and p.started_at>now()-interval '3 minutes');
$job$);
