/* Gather — Family Calendar, touchscreen/kiosk UI.
 * Original UI. Talks to the existing on-device API (local-api.js) so all
 * existing Gather data (members/events/tasks/lists/meals/display) carries over.
 * Works on any touchscreen: phone, tablet, PC, wall display, TV browser. */
(function () {
  "use strict";
  var L = window.GatherLogic;
  var BUILD = "20261220.2";
  var COLORS = ["#2f6f4e","#2563eb","#e07b24","#9333ea","#db2777","#0891b2","#ca8a04","#dc2626"];
  var state = { tab:"today", view:"week", cursor:new Date(), members:[], events:[], tasks:[],
    lists:[], meals:[], display:null, filterMember:null, weather:null, locked:false,
    sleeping:false, saver:false, lastTouch:Date.now(), photoIdx:0 };
  var SCREEN_KEY = "gather-kiosk";
  try { SCREEN_KEY = localStorage.getItem("gather.screenKey") || SCREEN_KEY;
    localStorage.setItem("gather.screenKey", SCREEN_KEY); } catch(e){}

  // ---- tRPC (superjson subset, matches local-api.js) ----
  function sjIn(v){ return { json: v === undefined ? null : v }; }
  function sjOut(p){ if(!p||typeof p!=="object") return p;
    var r=p.json, vals=p.meta&&p.meta.values;
    function conv(v,t){ return t==="Date"?new Date(v):t==="undefined"?undefined:v; }
    function apply(map){ for(var path in map){ if(path===""){r=conv(r,map[path][0]);continue;}
      var parts=path.split("."),par=r; for(var i=0;i<parts.length-1;i++)par=par[parts[i]];
      par[parts[parts.length-1]]=conv(par[parts[parts.length-1]],map[path][0]); } }
    if(Array.isArray(vals)){ r=conv(r,vals[0]); if(vals[1])apply(vals[1]); }
    else if(vals) apply(vals);
    return r; }
  async function call(path, input, mutation){
    var url = "/api/trpc/" + path, init = { headers:{"Content-Type":"application/json"} };
    if (mutation){ init.method="POST"; init.body=JSON.stringify(sjIn(input||{})); }
    else url += "?input=" + encodeURIComponent(JSON.stringify(sjIn(input||{})));
    var res = await fetch(url, init), body = await res.json();
    if (body.error) throw new Error((sjOut(body.error)||{}).message || "Error");
    return sjOut(body.result.data);
  }
  var q = function(p,i){return call(p,i,false);}, m = function(p,i){return call(p,i,true);};

  function esc(s){ return String(s==null?"":s).replace(/[&<>"']/g,function(c){
    return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
  function member(id){ return state.members.find(function(x){return x.id===id;}); }
  function colorOf(e){ var mb=e.memberId!=null?member(e.memberId):null;
    return (mb&&mb.color)||e.color||"#888"; }
  function fmtTime(t){ return new Date(t).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"}); }
  function fmtDay(d){ return d.toLocaleDateString([], {weekday:"long",month:"long",day:"numeric"}); }

  async function refresh(){
    var r = await Promise.all([ q("planner.members.list"), q("planner.events.list"),
      q("planner.tasks.list"), q("household.lists.list"), q("household.meals.list"),
      q("household.display.get",{screenKey:SCREEN_KEY}) ]);
    state.members=r[0]; state.events=r[1]; state.tasks=r[2];
    state.lists=r[3]; state.meals=r[4]; state.display=r[5];
    render();
  }

  // ---- weather (web/kiosk online; cached; silently absent offline) ----
  async function weather(){
    try{ var c=JSON.parse(localStorage.getItem("gather.weather")||"null");
      if(c) state.weather=c; }catch(e){}
    try{
      var lat=39.12, lon=-88.54; // Effingham, IL area default
      var url="https://api.open-meteo.com/v1/forecast?latitude="+lat+"&longitude="+lon+
        "&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code"+
        "&temperature_unit=fahrenheit&timezone=auto&forecast_days=3";
      var r=await fetch(url); if(!r.ok) return;
      var j=await r.json();
      state.weather={ at:Date.now(), temp:Math.round(j.current.temperature_2m),
        code:j.current.weather_code,
        hi:Math.round(j.daily.temperature_2m_max[0]), lo:Math.round(j.daily.temperature_2m_min[0]) };
      try{localStorage.setItem("gather.weather",JSON.stringify(state.weather));}catch(e){}
      renderHeader();
    }catch(e){/* offline / no INTERNET permission: keep cached or none */}
  }
  function wxIcon(code){ if(code===0)return "☀️"; if(code<=3)return "⛅"; if(code<=48)return "🌫️";
    if(code<=67)return "🌧️"; if(code<=77)return "🌨️"; if(code<=82)return "🌦️"; return "⛈️"; }

  // ---- photos (on-device only) ----
  function photos(){ try{return JSON.parse(localStorage.getItem("gather.photos")||"[]");}catch(e){return[];} }
  function savePhotos(p){ localStorage.setItem("gather.photos",JSON.stringify(p)); }

  // ---- rendering ----
  var root;
  function renderHeader(){
    var el=document.getElementById("hdr"); if(!el) return;
    var now=new Date(), w=state.weather;
    el.innerHTML='<span class="brand">Gather</span>'+
      '<span class="clock">'+esc(now.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}))+'</span>'+
      '<span>'+esc(fmtDay(now))+'</span>'+
      (w?'<span class="weather">'+wxIcon(w.code)+' '+w.temp+'°F · H '+w.hi+'° L '+w.lo+'°</span>':"")+
      '<button id="kioskBtn">⛶ Full screen</button>'+
      (state.display&&state.display.lockPinSet?'<button id="lockBtn">🔒 Lock</button>':"");
    document.getElementById("kioskBtn").onclick=kiosk;
    var lb=document.getElementById("lockBtn"); if(lb)lb.onclick=function(){state.locked=true;render();};
  }
  async function kiosk(){
    try{ if(document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen(); }catch(e){}
    try{ if(navigator.wakeLock) await navigator.wakeLock.request("screen"); }catch(e){}
  }
  function tabs(){
    var t=[["today","🏠 Today"],["calendar","📅 Calendar"],["chores","⭐ Chores"],
      ["lists","🛒 Lists"],["meals","🍽️ Meals"],["photos","🖼️ Photos"],["settings","⚙️ Settings"]];
    return '<nav class="tabs">'+t.map(function(x){
      return '<button data-tab="'+x[0]+'" class="'+(state.tab===x[0]?"on":"")+'">'+x[1]+'</button>';
    }).join("")+"</nav>";
  }
  function memberChips(){
    var h='<div class="row" style="margin-bottom:12px"><button class="chip" data-filter="">Everyone</button>';
    state.members.forEach(function(mb){
      h+='<button class="chip" data-filter="'+mb.id+'" '+(state.filterMember===mb.id?'style="outline:3px solid '+esc(mb.color)+'"':"")+
        '><span class="dot" style="background:'+esc(mb.color)+'"></span>'+esc(mb.name)+'</button>'; });
    return h+"</div>";
  }
  function evHtml(e){
    var mb=e.memberId!=null?member(e.memberId):null;
    return '<div class="ev" style="border-left-color:'+esc(colorOf(e))+'"><b>'+esc(e.title)+'</b>'+
      (e.allDay?"All day":fmtTime(e.startsAt)+" – "+fmtTime(e.endsAt))+
      (mb?" · "+esc(mb.name):"")+(e.location?" · "+esc(e.location):"")+
      ' <button data-delev="'+e.id+'" class="danger" style="min-height:44px">Delete</button></div>';
  }
  function filteredEvents(){ return state.filterMember==null?state.events:
    state.events.filter(function(e){return e.memberId===state.filterMember;}); }

  function viewToday(){
    var today=new Date(), evs=L.eventsOnDay(filteredEvents(),today);
    var chores=state.tasks.filter(function(t){return t.status!=="done";}).slice(0,8);
    var meals=state.meals.filter(function(x){return x.dateKey===L.dateKey(today);});
    var h="<h2>"+esc(fmtDay(today))+"</h2>"+memberChips();
    h+='<div class="card"><h3>Today\'s schedule</h3>'+
      (evs.length?evs.map(evHtml).join(""):"<p>Nothing scheduled. 🎉</p>")+"</div>";
    h+='<div class="card"><h3>⭐ Chores to do</h3>'+(chores.length?chores.map(choreRow).join(""):"<p>All done!</p>")+"</div>";
    h+='<div class="card"><h3>🍽️ Meals today</h3>'+
      (meals.length?meals.map(function(x){return "<p><b>"+esc(x.mealType)+":</b> "+esc(x.title)+"</p>";}).join(""):"<p>No meals planned.</p>")+"</div>";
    return h;
  }
  function choreRow(t){
    var mb=t.memberId!=null?member(t.memberId):null;
    return '<div class="row card"><button class="bigcheck" data-chore="'+t.id+'" data-status="'+
      (t.status==="done"?"open":"done")+'">'+(t.status==="done"?"✅":"⬜")+'</button>'+
      '<div class="grow"><b class="'+(t.status==="done"?"done":"")+'">'+esc(t.title)+'</b>'+
      (mb?' <span class="dot" style="background:'+esc(mb.color)+'"></span> '+esc(mb.name):"")+
      (t.recurrence&&t.recurrence!=="none"?" · repeats "+esc(t.recurrence):"")+
      (t.dueAt?" · due "+esc(new Date(t.dueAt).toLocaleDateString()):"")+'</div>'+
      (t.points?'<span class="stars">⭐ '+t.points+'</span>':"")+
      '<button data-delchore="'+t.id+'" class="danger">Delete</button></div>';
  }
  function viewCalendar(){
    var c=state.cursor, h="<h2>Calendar</h2>"+memberChips()+
      '<div class="row"><button data-nav="-1">◀ Prev</button><button data-nav="0">Today</button>'+
      '<button data-nav="1">Next ▶</button>'+
      ["day","week","month"].map(function(v){return '<button data-view="'+v+'" class="'+
        (state.view===v?"on":"")+'">'+v[0].toUpperCase()+v.slice(1)+"</button>";}).join("")+"</div><br>";
    h+=eventForm();
    if(state.view==="day"){
      h+="<h3>"+esc(fmtDay(c))+"</h3>"+(L.eventsOnDay(filteredEvents(),c).map(evHtml).join("")||"<p>Nothing scheduled.</p>");
    } else if(state.view==="week"){
      h+='<div class="grid week">'+L.weekDays(c).map(function(d){
        return '<div class="daycell'+(L.sameDay(d,new Date())?" today":"")+'" data-day="'+L.dateKey(d)+'"><h3>'+
          esc(d.toLocaleDateString([],{weekday:"short",month:"numeric",day:"numeric"}))+"</h3>"+
          L.eventsOnDay(filteredEvents(),d).map(evHtml).join("")+"</div>"; }).join("")+"</div>";
    } else {
      h+='<div class="grid month">'+L.monthGrid(c).map(function(d){
        return '<div class="daycell'+(L.sameDay(d,new Date())?" today":"")+
          (d.getMonth()!==c.getMonth()?" other":"")+'" data-day="'+L.dateKey(d)+'"><h3>'+d.getDate()+"</h3>"+
          L.eventsOnDay(filteredEvents(),d).map(evHtml).join("")+"</div>"; }).join("")+"</div>";
    }
    return h;
  }
  function memberOptions(sel){
    return '<option value="">Everyone</option>'+state.members.map(function(mb){
      return '<option value="'+mb.id+'"'+(sel===mb.id?" selected":"")+">"+esc(mb.name)+"</option>"; }).join("");
  }
  function eventForm(){
    var d=L.dateKey(state.cursor);
    return '<form class="panel" id="evForm"><b>Add event</b><div class="cols">'+
      '<label>Title<input name="title" required placeholder="Soccer practice"></label>'+
      '<label>Who<select name="memberId">'+memberOptions()+'</select></label>'+
      '<label>Date<input name="date" type="date" value="'+d+'" required></label>'+
      '<label>Start<input name="start" type="time" value="17:00"></label>'+
      '<label>End<input name="end" type="time" value="18:00"></label>'+
      '<label>Where<input name="location" placeholder="Optional"></label></div>'+
      '<button class="primary">＋ Add event</button></form>';
  }
  function viewChores(){
    var totals=L.starTotals(state.tasks,state.members);
    var h="<h2>⭐ Chore chart</h2>";
    if(state.members.length) h+='<div class="row" style="margin-bottom:12px">'+state.members.map(function(mb){
      return '<span class="chip"><span class="dot" style="background:'+esc(mb.color)+'"></span>'+
        esc(mb.name)+' <span class="stars">⭐ '+(totals[mb.id]||0)+"</span></span>"; }).join("")+"</div>";
    h+='<form class="panel" id="choreForm"><b>Add chore</b><div class="cols">'+
      '<label>Chore<input name="title" required placeholder="Feed the dog"></label>'+
      '<label>Who<select name="memberId">'+memberOptions()+'</select></label>'+
      '<label>Stars<input name="points" type="number" min="0" max="100" value="1"></label>'+
      '<label>Repeats<select name="recurrence"><option value="none">Once</option>'+
      '<option value="daily">Daily</option><option value="weekly">Weekly</option>'+
      '<option value="monthly">Monthly</option></select></label></div>'+
      '<button class="primary">＋ Add chore</button></form>';
    h+=state.tasks.length?state.tasks.map(choreRow).join(""):"<p>No chores yet.</p>";
    h+='<button id="clearChores">Clear finished chores</button>';
    return h;
  }
  function viewLists(){
    var h="<h2>🛒 Lists</h2>"+
      '<form class="panel" id="listForm"><b>Add item</b><div class="cols">'+
      '<label>Item<input name="title" required placeholder="Milk"></label>'+
      '<label>List<select name="category"><option value="grocery">Grocery</option>'+
      '<option value="todo">To-do</option><option value="errand">Errands</option></select></label></div>'+
      '<button class="primary">＋ Add</button></form>';
    ["grocery","todo","errand"].forEach(function(cat){
      var items=state.lists.filter(function(x){return (x.category||"grocery")===cat;});
      if(!items.length)return;
      h+="<h3>"+({grocery:"🛒 Grocery",todo:"✅ To-do",errand:"🚗 Errands"}[cat])+"</h3>"+
        items.map(function(x){
          return '<div class="row card"><button class="bigcheck" data-list="'+x.id+'" data-status="'+
            (x.status==="done"?"open":"done")+'">'+(x.status==="done"?"✅":"⬜")+'</button>'+
            '<b class="grow '+(x.status==="done"?"done":"")+'">'+esc(x.title)+'</b>'+
            '<button data-dellist="'+x.id+'" class="danger">Delete</button></div>'; }).join("");
    });
    h+='<button id="clearLists">Clear finished items</button>';
    return h;
  }
  function viewMeals(){
    var days=L.weekDays(state.cursor);
    var h="<h2>🍽️ Meal plan</h2>"+
      '<div class="row"><button data-nav="-7">◀ Week</button><button data-nav="0">This week</button>'+
      '<button data-nav="7">Week ▶</button></div><br>'+
      '<form class="panel" id="mealForm"><b>Add meal</b><div class="cols">'+
      '<label>Meal<input name="title" required placeholder="Spaghetti"></label>'+
      '<label>Date<input name="date" type="date" value="'+L.dateKey(new Date())+'" required></label>'+
      '<label>Type<select name="mealType"><option>dinner</option><option>lunch</option>'+
      '<option>breakfast</option><option>snack</option></select></label>'+
      '<label>Ingredients (comma list)<input name="ingredients" placeholder="pasta, sauce"></label></div>'+
      '<button class="primary">＋ Add meal</button></form>'+
      '<div class="grid week">'+days.map(function(d){
        var ms=state.meals.filter(function(x){return x.dateKey===L.dateKey(d);});
        return '<div class="daycell'+(L.sameDay(d,new Date())?" today":"")+'"><h3>'+
          esc(d.toLocaleDateString([],{weekday:"short",month:"numeric",day:"numeric"}))+"</h3>"+
          ms.map(function(x){return '<div class="ev"><b>'+esc(x.title)+'</b>'+esc(x.mealType)+
            (x.ingredients?' <button data-ing="'+x.id+'" style="min-height:44px">🛒 Ingredients → list</button>':"")+
            ' <button data-delmeal="'+x.id+'" class="danger" style="min-height:44px">Delete</button></div>';}).join("")+
          "</div>"; }).join("")+"</div>";
    return h;
  }
  function viewPhotos(){
    var p=photos();
    return "<h2>🖼️ Photos</h2><p>Photos stay on this device and play as the screensaver when Gather sits idle.</p>"+
      '<div class="row"><label class="chip">＋ Add photos<input id="photoIn" type="file" accept="image/*" multiple hidden></label>'+
      '<button id="saverNow">▶ Start screensaver</button></div><br>'+
      (p.length?'<div class="photos">'+p.map(function(src,i){
        return '<figure><img src="'+src+'" alt=""><button data-delphoto="'+i+'" class="danger">Remove</button></figure>';
      }).join("")+"</div>":"<p>No photos yet.</p>");
  }
  function apiSyncHtml(){
    var c=window.GatherSync?GatherSync.cfg():{base:"",key:"",auto:false,lastSync:0};
    return '<form class="panel" id="apiForm"><b>API sync (optional)</b>'+
      '<p>Local-first: Gather works offline on this device. Connect the Gather API '+
      'to share one calendar across touchscreens. Key stays on this device.</p>'+
      '<div class="cols"><label>API base URL<input name="apiBase" placeholder="http://192.168.1.226:8787" value="'+esc(c.base)+'"></label>'+
      '<label>API key<input name="apiKey" type="password" placeholder="'+(c.key?"•••••••• (saved)":"paste key")+'" value=""></label>'+
      '<label>Auto-sync<select name="apiAuto"><option value="0"'+(!c.auto?" selected":"")+'>Off</option>'+
      '<option value="1"'+(c.auto?" selected":"")+'>On</option></select></label></div>'+
      '<div class="row"><button class="primary">Save API settings</button>'+
      '<button type="button" id="apiTest">Test</button>'+
      '<button type="button" id="apiPull">⬇ Pull from API</button>'+
      '<button type="button" id="apiPush">⬆ Push to API</button></div>'+
      '<p id="apiStatus">'+(c.lastSync?"Last sync: "+esc(new Date(c.lastSync).toLocaleString()):"Not synced yet.")+'</p></form>';
  }
  function viewSettings(){
    var d=state.display||{};
    var idle=Number(localStorage.getItem("gather.idleMin")||5);
    return "<h2>⚙️ Settings</h2>"+
      '<form class="panel" id="memberForm"><b>Family profiles</b>'+
      state.members.map(function(mb){
        return '<div class="row"><span class="dot" style="background:'+esc(mb.color)+'"></span>'+
          '<b class="grow">'+esc(mb.name)+'</b><button type="button" data-delmember="'+mb.id+'" class="danger">Remove</button></div>';
      }).join("")+
      '<div class="cols"><label>Name<input name="name" required placeholder="Austin"></label>'+
      '<label>Color<input name="color" type="color" value="'+COLORS[state.members.length%COLORS.length]+'"></label></div>'+
      '<button class="primary">＋ Add person</button></form>'+
      '<form class="panel" id="displayForm"><b>Wall display / kiosk</b><div class="cols">'+
      '<label>Screen name<input name="screenName" value="'+esc(d.screenName||"Calendar Display")+'"></label>'+
      '<label>Screensaver after (minutes, 0=off)<input name="idleMin" type="number" min="0" max="120" value="'+idle+'"></label>'+
      '<label>Sleep starts<input name="sleepStart" type="time" value="'+esc(d.sleepStart||"22:00")+'"></label>'+
      '<label>Sleep ends<input name="sleepEnd" type="time" value="'+esc(d.sleepEnd||"06:30")+'"></label>'+
      '<label>Sleep mode<select name="sleepEnabled"><option value="1"'+(d.sleepEnabled?" selected":"")+'>On</option>'+
      '<option value="0"'+(!d.sleepEnabled?" selected":"")+'>Off</option></select></label>'+
      '<label>Parent PIN (blank = keep'+(d.lockPinSet?", set":"")+', "off" = remove)<input name="lockPin" inputmode="numeric" placeholder="••••"></label></div>'+
      '<button class="primary">Save display settings</button></form>'+
      apiSyncHtml()+
      '<div class="card"><b>Any touchscreen:</b> open Gather in the browser on a tablet, PC, or TV, tap '+
      '<b>⛶ Full screen</b>, and it runs as a wall calendar. Big buttons work with fingers in portrait or landscape. '+
      'Data stays on that device.</div>';
  }

  function overlayHtml(){
    if(state.locked){
      return '<div class="overlay"><div><div class="big">🔒</div><div class="sub">Enter parent PIN</div>'+
        '<div class="sub" id="pinDots"></div><div class="pinpad">'+
        [1,2,3,4,5,6,7,8,9,"C",0,"⌫"].map(function(k){
          return '<button data-pin="'+k+'">'+k+"</button>"; }).join("")+"</div></div></div>";
    }
    if(state.sleeping){
      var now=new Date();
      return '<div class="overlay" id="sleepOv"><div><div class="big">'+
        esc(now.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}))+'</div>'+
        '<div class="sub">'+esc(fmtDay(now))+' · tap to wake</div></div></div>';
    }
    if(state.saver){
      var p=photos(), now2=new Date();
      var img=p.length?'<img src="'+p[state.photoIdx%p.length]+'" alt="">':"";
      var evs=L.eventsOnDay(state.events,now2).slice(0,3);
      return '<div class="overlay" id="saverOv">'+img+'<div><div class="big">'+
        esc(now2.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}))+'</div>'+
        '<div class="sub">'+esc(fmtDay(now2))+
        (state.weather?" · "+wxIcon(state.weather.code)+" "+state.weather.temp+"°F":"")+"</div>"+
        evs.map(function(e){return '<div class="sub">'+esc(fmtTime(e.startsAt))+" "+esc(e.title)+"</div>";}).join("")+
        '<div class="sub">tap to wake</div></div></div>';
    }
    return "";
  }

  var pinBuf="";
  function render(){
    if(!root) return;
    var body = state.tab==="today"?viewToday():state.tab==="calendar"?viewCalendar():
      state.tab==="chores"?viewChores():state.tab==="lists"?viewLists():
      state.tab==="meals"?viewMeals():state.tab==="photos"?viewPhotos():viewSettings();
    root.innerHTML='<header id="hdr"></header>'+tabs()+"<main>"+body+"</main>"+overlayHtml()+
      '<footer>Gather · build '+BUILD+' <button onclick="location.replace(location.pathname+\'?fresh=\'+Date.now())">Refresh</button></footer>';
    renderHeader(); wire();
  }
  function on(sel,ev,fn){ document.querySelectorAll(sel).forEach(function(el){
    el.addEventListener(ev,function(e){fn(el,e);}); }); }
  function wire(){
    on("[data-tab]","click",function(el){state.tab=el.dataset.tab;render();});
    on("[data-filter]","click",function(el){
      state.filterMember=el.dataset.filter?Number(el.dataset.filter):null;render();});
    on("[data-view]","click",function(el){state.view=el.dataset.view;render();});
    on("[data-nav]","click",function(el){ var n=Number(el.dataset.nav);
      if(n===0) state.cursor=new Date();
      else if(Math.abs(n)===7) state.cursor=L.addDays(state.cursor,n);
      else state.cursor=L.addDays(state.cursor, n*(state.view==="month"?30:state.view==="week"?7:1));
      render(); });
    on("[data-day]","click",function(el,e){ if(e.target.closest("button"))return;
      var p=el.dataset.day.split("-"); state.cursor=new Date(+p[0],+p[1]-1,+p[2]);
      state.view="day"; render(); });
    on("[data-delev]","click",async function(el){await m("planner.events.remove",{id:+el.dataset.delev});refresh();});
    on("[data-chore]","click",async function(el){
      await m("planner.tasks.toggle",{id:+el.dataset.chore,status:el.dataset.status});refresh();});
    on("[data-delchore]","click",async function(el){await m("planner.tasks.remove",{id:+el.dataset.delchore});refresh();});
    on("[data-list]","click",async function(el){
      await m("household.lists.toggle",{id:+el.dataset.list,status:el.dataset.status});refresh();});
    on("[data-dellist]","click",async function(el){await m("household.lists.remove",{id:+el.dataset.dellist});refresh();});
    on("[data-delmeal]","click",async function(el){await m("household.meals.remove",{id:+el.dataset.delmeal});refresh();});
    on("[data-ing]","click",async function(el){ var meal=state.meals.find(function(x){return x.id===+el.dataset.ing;});
      if(meal&&meal.ingredients){await m("household.meals.addIngredientsToList",{ingredients:meal.ingredients});
        state.tab="lists";refresh();} });
    on("[data-delmember]","click",async function(el){await m("planner.members.remove",{id:+el.dataset.delmember});refresh();});
    on("[data-delphoto]","click",function(el){ var p=photos(); p.splice(+el.dataset.delphoto,1);
      savePhotos(p); render(); });
    on("[data-pin]","click",async function(el){ var k=el.dataset.pin;
      if(k==="C")pinBuf=""; else if(k==="⌫")pinBuf=pinBuf.slice(0,-1); else pinBuf+=k;
      var dots=document.getElementById("pinDots"); if(dots)dots.textContent="●".repeat(pinBuf.length);
      if(pinBuf.length>=4){ var r=await m("household.display.verifyPin",{screenKey:SCREEN_KEY,pin:pinBuf});
        pinBuf=""; if(r&&r.ok){state.locked=false;render();}
        else if(dots)dots.textContent="Wrong PIN"; } });
    var so=document.getElementById("sleepOv");
    if(so)so.onclick=function(){state.sleeping=false;state.lastTouch=Date.now();render();
      setTimeout(checkIdle,60000);};
    var sv=document.getElementById("saverOv");
    if(sv)sv.onclick=function(){state.saver=false;state.lastTouch=Date.now();render();};
    var f;
    if((f=document.getElementById("evForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f), p=String(fd.get("date")).split("-");
      function at(t){var h=String(t||"17:00").split(":");return new Date(+p[0],+p[1]-1,+p[2],+h[0],+h[1]).getTime();}
      await m("planner.events.create",{title:fd.get("title"),
        memberId:fd.get("memberId")?Number(fd.get("memberId")):null,
        startsAt:at(fd.get("start")),endsAt:at(fd.get("end")),
        location:fd.get("location")||null,color:"#2f6f4e",allDay:false});
      refresh();};
    if((f=document.getElementById("choreForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f);
      await m("planner.tasks.create",{title:fd.get("title"),
        memberId:fd.get("memberId")?Number(fd.get("memberId")):null,
        points:Number(fd.get("points"))||0,recurrence:fd.get("recurrence"),
        dueAt:Date.now(),status:"open",priority:"medium"});
      refresh();};
    if((f=document.getElementById("listForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f);
      await m("household.lists.create",{title:fd.get("title"),category:fd.get("category"),status:"open"});
      refresh();};
    if((f=document.getElementById("mealForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f);
      await m("household.meals.create",{title:fd.get("title"),dateKey:fd.get("date"),
        mealType:fd.get("mealType"),ingredients:fd.get("ingredients")||null});
      refresh();};
    if((f=document.getElementById("memberForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f);
      await m("planner.members.create",{name:fd.get("name"),color:fd.get("color")});refresh();};
    if((f=document.getElementById("displayForm")))f.onsubmit=async function(e){e.preventDefault();
      var fd=new FormData(f);
      try{localStorage.setItem("gather.idleMin",String(fd.get("idleMin")));}catch(err){}
      var pin=String(fd.get("lockPin")||"").trim();
      var payload={screenKey:SCREEN_KEY,screenName:fd.get("screenName"),
        sleepStart:fd.get("sleepStart"),sleepEnd:fd.get("sleepEnd"),
        sleepEnabled:fd.get("sleepEnabled")==="1"};
      if(pin==="off")payload.lockPin=""; else if(pin)payload.lockPin=pin;
      await m("household.display.save",payload);refresh();};
    var apiStatus=function(msg){var el=document.getElementById("apiStatus");if(el)el.textContent=msg;};
    if((f=document.getElementById("apiForm")))f.onsubmit=function(e){e.preventDefault();
      var fd=new FormData(f), cur=GatherSync.cfg();
      GatherSync.saveCfg({base:String(fd.get("apiBase")||"").trim(),
        key:String(fd.get("apiKey")||"").trim()||cur.key,
        auto:fd.get("apiAuto")==="1"});
      apiStatus("Saved. Tap Test to check the connection.");};
    var at=document.getElementById("apiTest");
    if(at)at.onclick=async function(){try{var h=await GatherSync.test();
      apiStatus("Connected ✓ build "+h.build);}catch(err){apiStatus("Failed: "+err.message);}};
    var ap=document.getElementById("apiPull");
    if(ap)ap.onclick=async function(){if(!confirm("Pull replaces this device's Gather data with the API copy. Continue?"))return;
      try{await GatherSync.pull();apiStatus("Pulled ✓");refresh();}
      catch(err){apiStatus("Pull failed: "+err.message);}};
    var au=document.getElementById("apiPush");
    if(au)au.onclick=async function(){if(!confirm("Push replaces the API copy with this device's Gather data. Continue?"))return;
      try{var o=await GatherSync.push();apiStatus("Pushed ✓ "+JSON.stringify(o.counts));}
      catch(err){apiStatus("Push failed: "+err.message);}};
    var cc=document.getElementById("clearChores");
    if(cc)cc.onclick=async function(){await m("planner.tasks.clearCompleted",{});refresh();};
    var cl=document.getElementById("clearLists");
    if(cl)cl.onclick=async function(){await m("household.lists.clearDone",{});refresh();};
    var sn=document.getElementById("saverNow");
    if(sn)sn.onclick=function(){state.saver=true;render();};
    var pi=document.getElementById("photoIn");
    if(pi)pi.onchange=function(){ Array.from(pi.files).forEach(function(file){
      var img=new Image(), url=URL.createObjectURL(file);
      img.onload=function(){ var c=document.createElement("canvas"),
          scale=Math.min(1,1280/Math.max(img.width,img.height));
        c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
        c.getContext("2d").drawImage(img,0,0,c.width,c.height);
        var p=photos(); p.push(c.toDataURL("image/jpeg",0.82));
        try{savePhotos(p);}catch(err){alert("Photo storage full on this device.");}
        URL.revokeObjectURL(url); render(); };
      img.src=url; }); };
  }

  function checkIdle(){
    var now=new Date(), d=state.display;
    if(!state.locked && d && L.inSleep(now,d.sleepStart,d.sleepEnd,!!d.sleepEnabled)){
      if(!state.sleeping){state.sleeping=true;state.saver=false;render();} return; }
    if(state.sleeping){state.sleeping=false;render();}
    var idleMin=Number(localStorage.getItem("gather.idleMin")||5);
    if(!state.locked && idleMin>0 && Date.now()-state.lastTouch>idleMin*60000){
      if(!state.saver){state.saver=true;render();}
      else {state.photoIdx++;render();}
    }
    renderHeader();
  }
  ["pointerdown","keydown","touchstart"].forEach(function(ev){
    document.addEventListener(ev,function(){ if(!state.saver&&!state.sleeping)state.lastTouch=Date.now(); },{passive:true});
  });

  document.addEventListener("DOMContentLoaded",function(){
    root=document.getElementById("root");
    render(); refresh().catch(function(e){ root.innerHTML="<main><p>Could not load Gather data: "+esc(e.message)+"</p></main>"; });
    weather(); setInterval(weather,30*60000); setInterval(checkIdle,20000);
    window.addEventListener("gather-synced",function(){refresh().catch(function(){});});
  });
})();
