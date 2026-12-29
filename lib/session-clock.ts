// Compact XNYS closures and early closes from the same exchange calendar
// as the scheduler. Times are resolved in New York, not the device zone.
import calendar from './exchange-days.json';

const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const hourFormat=new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'});
const closed=new Set(calendar.closed), early=new Set(calendar.early);
export const easternDay=(ms:number)=>dayFormat.format(ms);
export const oneDay=86400_000;
export function isSession(day:string){
  if(typeof day!=='string'||day<calendar.from||day>calendar.through||!/^\d{4}-\d\d-\d\d$/.test(day)||closed.has(day))return false;
  const t=new Date(day);
  return t.getUTCDay()>0&&t.getUTCDay()<6&&t.toISOString().slice(0,10)===day;
}
export function sessionTimes(day:string){
  if(!isSession(day))return null;
  const noon=Date.parse(day+'T12:00:00Z');
  const midnight=noon-Number(hourFormat.format(noon))*3600000;
  return {day,open:midnight+570*60000,close:midnight+(early.has(day)?13:16)*3600000};
}
export function preceding(day:string) {
  for(let i=1;i<=14;i++){
    const prior=new Date(Date.parse(day)-i*oneDay).toISOString().slice(0,10);
    if(isSession(prior))return prior;
  }
  return '';
}
export function clock(now=Date.now()){
  const today=easternDay(now),session=sessionTimes(today);
  const unknown=today<calendar.from||today>calendar.through;
  const state=unknown?'日曆待更新':!session?'休市':now<session.open?'盤前':now<session.close?'盤中':'盤後';
  const prior=preceding(today);
  const expected=session&&now>=session.close+45*60000?today:prior;
  const trading=session&&now>=session.open?today:prior;
  return {today,state,session,prior,expected,trading,unknown};
}
export function displayTaipei(ms:number){
  return new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
}
