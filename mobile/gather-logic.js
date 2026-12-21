/* Gather pure helpers — browser + node testable. */
(function (root) {
  "use strict";
  function pad(n){return String(n).padStart(2,"0");}
  function dateKey(d){d=new Date(d);return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());}
  function startOfDay(d){d=new Date(d);d.setHours(0,0,0,0);return d;}
  function addDays(d,n){d=new Date(d);d.setDate(d.getDate()+n);return d;}
  function startOfWeek(d){d=startOfDay(d);d.setDate(d.getDate()-d.getDay());return d;} // Sunday
  function weekDays(d){var s=startOfWeek(d),out=[];for(var i=0;i<7;i++)out.push(addDays(s,i));return out;}
  function monthGrid(d){var first=new Date(d.getFullYear(),d.getMonth(),1),s=startOfWeek(first),out=[];
    for(var i=0;i<42;i++)out.push(addDays(s,i));return out;}
  function sameDay(a,b){return dateKey(a)===dateKey(b);}
  function eventsOnDay(events,day){return events.filter(function(e){
    return Number(e.startsAt)<addDays(startOfDay(day),1).getTime()&&Number(e.endsAt)>=startOfDay(day).getTime();})
    .sort(function(a,b){return Number(a.startsAt)-Number(b.startsAt);});}
  function parseHM(s){var m=/^(\d{1,2}):(\d{2})$/.exec(String(s||""));return m?Number(m[1])*60+Number(m[2]):null;}
  function inSleep(now,start,end,enabled){if(!enabled)return false;
    var s=parseHM(start),e=parseHM(end);if(s===null||e===null||s===e)return false;
    var t=now.getHours()*60+now.getMinutes();
    return s<e?(t>=s&&t<e):(t>=s||t<e);}
  function starTotals(tasks,members){var out={};members.forEach(function(m){out[m.id]=0;});
    tasks.forEach(function(t){if(t.status==="done"&&t.memberId!=null&&out[t.memberId]!==undefined)
      out[t.memberId]+=Number(t.points)||0;});return out;}
  function nextOccurrence(dueAt,rec){var n=new Date(dueAt);
    if(rec==="daily")n.setDate(n.getDate()+1);
    if(rec==="weekly")n.setDate(n.getDate()+7);
    if(rec==="monthly")n.setMonth(n.getMonth()+1);return n.getTime();}
  var api={dateKey:dateKey,startOfDay:startOfDay,addDays:addDays,startOfWeek:startOfWeek,
    weekDays:weekDays,monthGrid:monthGrid,sameDay:sameDay,eventsOnDay:eventsOnDay,
    parseHM:parseHM,inSleep:inSleep,starTotals:starTotals,nextOccurrence:nextOccurrence};
  root.GatherLogic=api;
  if(typeof module!=="undefined"&&module.exports)module.exports=api;
})(typeof window!=="undefined"?window:globalThis);
