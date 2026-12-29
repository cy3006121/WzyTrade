-- All times are UTC wake-up windows, not assumptions about EDT/EST.
-- Each invocation must match the official session calendar.
select cron.schedule('wzy-market-input','*/5 13-21 * * 1-5',$job$
  select wzy_private.refresh_quotes() from public.market_sessions
    where now() between opens_at and closes_at+interval '20 minutes';
$job$);
select cron.schedule('wzy-market-publish','1-59/5 13-21 * * 1-5',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"market"}'::jsonb,timeout_milliseconds=>45000)
  from public.market_sessions where now() between opens_at and closes_at+interval '22 minutes'
    and exists(select from wzy_private.quotes where sent_at>now()-interval '2 minutes');
$job$);
select cron.schedule('wzy-horizons-publish','*/10 0-8,17-23 * * *',$job$
  select net.http_post(
    url=>rtrim((select decrypted_secret from vault.decrypted_secrets where name='alphaswing_url'),'/')||'/functions/v1/wzy-live',
    headers=>jsonb_build_object('Content-Type','application/json','X-AlphaSwing-Token',
      (select decrypted_secret from vault.decrypted_secrets where name='alphaswing_cron_token')),
    body=>'{"mode":"close"}'::jsonb,timeout_milliseconds=>90000)
  from public.market_sessions s where now() between s.closes_at+interval '55 minutes' and s.closes_at+interval '12 hours'
    and not exists(select from storage.objects where bucket_id='wzytrade-live-public'
      and name='close.json' and updated_at>s.closes_at)
    and (select count(*) from wzy_private.input where day=s.session_date)=618
    and (select count(*) from wzy_private.input i join net._http_response r on r.id=i.request_id
      where i.day=s.session_date and r.status_code=200)>=557;
$job$);
