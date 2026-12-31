-- Retry missing and rejected documents even after a partial first release.
-- Overnight recovery uses new requests only for still missing instruments.
select cron.schedule('wzy-stage-close','* 0-1,11-12,17-23 * * *',$job$
  select wzy_private.stage() from public.market_sessions s
  where now() between s.closes_at+interval '45 minutes' and s.closes_at+interval '4 hours'
    and exists(select from wzy_private.input i where i.day is distinct from s.session_date
      or (i.attempts<3 and i.sent_at<now()-interval '12 minutes'));
  select wzy_private.repair_close() where extract(hour from now() at time zone 'UTC') in (11,12)
    and extract(minute from now())=2;
$job$);
