-- UTC wakes the scheduler. XNYS closes, including half days, determine work.
select cron.schedule('wzy-stage-close','* 0-8,17-23 * * *',$job$
  select wzy_private.stage()
  from (
    select closes_at from public.market_sessions where closes_at<=now()-interval '45 minutes'
    order by session_date desc limit 1
  ) s where now()<s.closes_at+interval '12 hours'
   and not exists(select from storage.objects where bucket_id='wzytrade-live-public'
     and name='close.json' and updated_at>s.closes_at)
   and exists(select from wzy_private.input i where i.sent_at is null
     or i.sent_at<s.closes_at or i.attempts<3 and i.sent_at<now()-interval '12 minutes'
       and i.sent_at>now()-interval '2 hours');
$job$);
