-- Retry missing and rejected documents even after a partial first release.
-- All reads and revisions finish within pg_net's six-hour retention budget.
select cron.schedule('wzy-stage-close','* 0-1,17-23 * * *',$job$
  select wzy_private.stage() from public.market_sessions s
  where now() between s.closes_at+interval '45 minutes' and s.closes_at+interval '4 hours'
    and exists(select from wzy_private.input i where i.day is distinct from s.session_date
      or (i.attempts<3 and i.sent_at<now()-interval '12 minutes'));
$job$);
