/* Gather — Family Calendar (mobile) local API.
 * The desktop app runs a LAN Node server with NO authentication: any device
 * on the network can read/write/delete the family database. The mobile build
 * removes that surface entirely — there is no server and no LAN sharing.
 * This script intercepts the UI's /api/trpc fetches and answers them from an
 * on-device store in localStorage, porting the desktop data layer (same
 * record shapes, sorting, recurrence logic). Data never leaves this device.
 * Display lock PIN: stored only as a salted SHA-256 hash, never returned by
 * any procedure, verified here (mirrors the desktop scrypt fix).
 */
(function () {
  "use strict";
  var LS_KEY = "gather.mobile.data.v1";

  function emptyStore() {
    return { version: 1, nextIds: { familyMembers: 1, events: 1, tasks: 1, sharedLists: 1, mealPlans: 1, displaySettings: 1 },
      familyMembers: [], events: [], tasks: [], sharedLists: [], mealPlans: [], displaySettings: [] };
  }
  function load() {
    try { var raw = localStorage.getItem(LS_KEY); if (!raw) return emptyStore();
      var p = JSON.parse(raw), s = emptyStore();
      for (var k of Object.keys(s)) if (p[k] !== undefined) s[k] = p[k];
      return s;
    } catch (e) { return emptyStore(); }
  }
  function save(s) { try { localStorage.setItem(LS_KEY, JSON.stringify(s)); }
    catch (e) { throw new Error("Could not save on this device (storage full)."); } }
  function alloc(s, t) { var id = s.nextIds[t] || 1; s.nextIds[t] = id + 1; return id; }
  function dates(row, fields) { var r = Object.assign({}, row);
    for (var f of fields) if (r[f] != null) r[f] = new Date(Number(r[f])); return r; }
  function ms(v) { return v == null ? null : (v instanceof Date ? v.getTime() : Number(v)); }
  function sanitize(row) { if (!row) return row; var r = Object.assign({}, row);
    var set = typeof r.lockPin === "string" && r.lockPin.length > 0; delete r.lockPin; r.lockPinSet = set; return r; }

  async function hashPin(pin, salt) {
    var data = new TextEncoder().encode(salt + ":" + pin);
    var buf = await crypto.subtle.digest("SHA-256", data);
    return "$sha256$" + salt + "$" + Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
  }
  async function normalizePin(v) {
    if (v === undefined || v === null) return undefined;
    if (v === "") return "";
    if (String(v).startsWith("$sha256$")) return v;
    var salt = Array.from(crypto.getRandomValues(new Uint8Array(8))).map(b => b.toString(16).padStart(2, "0")).join("");
    return hashPin(String(v), salt);
  }

  // ---- data layer (ported from desktop dist/index.cjs LocalDatabase) ----
  var db = {
    listMembers(s) { return [...s.familyMembers].sort((a,b)=>String(a.name).localeCompare(String(b.name))).map(r=>dates(r,["createdAt","updatedAt"])); },
    insertMember(s,i){ var now=Date.now(),id=alloc(s,"familyMembers"); s.familyMembers.push({id,name:i.name,color:i.color,createdAt:now,updatedAt:now}); save(s); return {id}; },
    updateMember(s,id,i){ var r=s.familyMembers.find(x=>x.id===id); if(r){ if(i.name!==undefined)r.name=i.name; if(i.color!==undefined)r.color=i.color; r.updatedAt=Date.now(); save(s);} return {id}; },
    removeMember(s,id){ for(var c of [s.events,s.tasks,s.sharedLists]) for(var r of c) if(r.memberId===id)r.memberId=null;
      s.familyMembers=s.familyMembers.filter(r=>r.id!==id); save(s); return {id}; },
    listEvents(s,from,to){ return s.events.filter(r=>(from===undefined||Number(r.endsAt)>=from)&&(to===undefined||Number(r.startsAt)<to))
      .sort((a,b)=>Number(a.startsAt)-Number(b.startsAt)).map(r=>dates(r,["createdAt","updatedAt"])); },
    insertEvent(s,i){ var now=Date.now(),id=alloc(s,"events"); s.events.push({id,title:i.title,description:i.description??null,
      startsAt:ms(i.startsAt),endsAt:ms(i.endsAt),color:i.color,memberId:i.memberId??null,location:i.location??null,
      allDay:i.allDay?1:0,isCountdown:i.isCountdown?1:0,createdAt:now,updatedAt:now}); save(s); return {id}; },
    updateEvent(s,id,i){ var r=s.events.find(x=>x.id===id); if(r){ for(var f of ["title","description","color","memberId","location"]) if(i[f]!==undefined)r[f]=i[f]??null;
      if(i.allDay!==undefined)r.allDay=i.allDay?1:0; if(i.isCountdown!==undefined)r.isCountdown=i.isCountdown?1:0;
      if(i.startsAt!==undefined)r.startsAt=ms(i.startsAt); if(i.endsAt!==undefined)r.endsAt=ms(i.endsAt); r.updatedAt=Date.now(); save(s);} return {id}; },
    removeEvent(s,id){ s.events=s.events.filter(r=>r.id!==id); save(s); return {id}; },
    listTasks(s){ return [...s.tasks].sort((a,b)=>String(b.status).localeCompare(String(a.status))||(a.dueAt??Number.MAX_SAFE_INTEGER)-(b.dueAt??Number.MAX_SAFE_INTEGER)).map(r=>dates(r,["createdAt","updatedAt","completedAt"])); },
    getTask(s,id){ var r=s.tasks.find(x=>x.id===id); return r?dates(r,["createdAt","updatedAt","completedAt"]):undefined; },
    insertTask(s,i){ var now=Date.now(),id=alloc(s,"tasks"); s.tasks.push({id,title:i.title,description:i.description??null,dueAt:ms(i.dueAt),
      priority:i.priority??"medium",status:i.status??"open",memberId:i.memberId??null,points:i.points??0,recurrence:i.recurrence??"none",
      completedAt:ms(i.completedAt),createdAt:now,updatedAt:now}); save(s); return {id}; },
    updateTask(s,id,i){ var r=s.tasks.find(x=>x.id===id); if(r){ for(var f of ["title","description","priority","status","memberId","points","recurrence"]) if(i[f]!==undefined)r[f]=i[f]??null;
      if(i.dueAt!==undefined)r.dueAt=ms(i.dueAt); if(i.completedAt!==undefined)r.completedAt=ms(i.completedAt); r.updatedAt=Date.now(); save(s);} return {id}; },
    removeTask(s,id){ s.tasks=s.tasks.filter(r=>r.id!==id); save(s); return {id}; },
    clearCompleted(s){ s.tasks=s.tasks.filter(r=>r.status!=="done"); save(s); return {success:true}; },
    listLists(s){ return [...s.sharedLists].sort((a,b)=>String(b.status).localeCompare(String(a.status))||Number(a.createdAt)-Number(b.createdAt)).map(r=>dates(r,["createdAt","updatedAt"])); },
    insertList(s,i){ var now=Date.now(),id=alloc(s,"sharedLists"); s.sharedLists.push({id,title:i.title,category:i.category??"grocery",status:i.status??"open",memberId:i.memberId??null,createdAt:now,updatedAt:now}); save(s); return {id}; },
    updateList(s,id,i){ var r=s.sharedLists.find(x=>x.id===id); if(r){ for(var f of ["title","category","status","memberId"]) if(i[f]!==undefined)r[f]=i[f]??null; r.updatedAt=Date.now(); save(s);} return {id}; },
    removeList(s,id){ s.sharedLists=s.sharedLists.filter(r=>r.id!==id); save(s); return {id}; },
    clearDone(s){ s.sharedLists=s.sharedLists.filter(r=>r.status!=="done"); save(s); return {success:true}; },
    listMeals(s,dk){ return s.mealPlans.filter(r=>dk===undefined||r.dateKey===dk).sort((a,b)=>String(a.dateKey).localeCompare(String(b.dateKey))||String(a.mealType).localeCompare(String(b.mealType))).map(r=>dates(r,["createdAt","updatedAt"])); },
    insertMeal(s,i){ var now=Date.now(),id=alloc(s,"mealPlans"); s.mealPlans.push({id,dateKey:i.dateKey,mealType:i.mealType??"dinner",title:i.title,notes:i.notes??null,ingredients:i.ingredients??null,createdAt:now,updatedAt:now}); save(s); return {id}; },
    updateMeal(s,id,i){ var r=s.mealPlans.find(x=>x.id===id); if(r){ for(var f of ["dateKey","mealType","title","notes","ingredients"]) if(i[f]!==undefined)r[f]=i[f]??null; r.updatedAt=Date.now(); save(s);} return {id}; },
    removeMeal(s,id){ s.mealPlans=s.mealPlans.filter(r=>r.id!==id); save(s); return {id}; },
    listDisplay(s){ return [...s.displaySettings].sort((a,b)=>a.id-b.id).map(r=>dates(r,["updatedAt"])); },
    getDisplay(s,k){ var r=s.displaySettings.find(x=>String(x.screenKey??"")===k); return r?dates(r,["updatedAt"]):undefined; },
    async upsertDisplay(s,i){ var ex=s.displaySettings.find(r=>String(r.screenKey??"")===i.screenKey), now=Date.now();
      var pin = i.lockPin===undefined ? (ex?ex.lockPin:"") : await normalizePin(i.lockPin);
      if(ex){ Object.assign(ex,{screenName:i.screenName??"Calendar Display",sleepStart:i.sleepStart??"22:00",sleepEnd:i.sleepEnd??"06:30",
        sleepEnabled:i.sleepEnabled??1,lockPin:pin,lastSeenAt:ms(i.lastSeenAt),updatedAt:now}); save(s); return {id:ex.id}; }
      var id=alloc(s,"displaySettings"); s.displaySettings.push({id,screenKey:i.screenKey,screenName:i.screenName??"Calendar Display",
        sleepStart:i.sleepStart??"22:00",sleepEnd:i.sleepEnd??"06:30",sleepEnabled:i.sleepEnabled??1,lockPin:pin??"",lastSeenAt:ms(i.lastSeenAt),updatedAt:now});
      save(s); return {id}; }
  };

  function nextOccurrence(dueAt, rec) { var n=new Date(dueAt);
    if(rec==="daily")n.setDate(n.getDate()+1); if(rec==="weekly")n.setDate(n.getDate()+7); if(rec==="monthly")n.setMonth(n.getMonth()+1);
    return n.getTime(); }

  // ---- realtime: no SSE server; local EventSource shim ----
  var listeners = new Set();
  function publish() { for (var es of listeners) es._emit("planner.changed", { changedAt: Date.now() }); }
  window.EventSource = class {
    constructor(url) { this.url = url; this._handlers = {}; listeners.add(this);
      setTimeout(()=>this._emit("planner.ready",{connected:true}),0); }
    addEventListener(t, fn) { (this._handlers[t] = this._handlers[t] || []).push(fn); }
    removeEventListener(t, fn) { if(this._handlers[t]) this._handlers[t]=this._handlers[t].filter(f=>f!==fn); }
    _emit(t, data) { var ev = { type:t, data: JSON.stringify(data) };
      for (var fn of (this._handlers[t]||[])) try{fn(ev);}catch(e){}
      if (t==="message" && this.onmessage) this.onmessage(ev); }
    close() { listeners.delete(this); }
  };

  var procedures = {
    "system.health": () => ({ ok: true }),
    "system.lanAddress": () => ({ ip: "127.0.0.1", origin: window.location.origin }),
    "auth.me": () => null,
    "auth.logout": () => ({ success: true }),
    "planner.snapshot": (s) => ({ members: db.listMembers(s), events: db.listEvents(s), tasks: db.listTasks(s), syncedAt: Date.now() }),
    "planner.connection": () => ({ mode: "On-device", realtime: "local", syncedAt: Date.now() }),
    "planner.members.list": (s) => db.listMembers(s),
    "planner.members.create": (s,i) => { var r=db.insertMember(s,i); publish(); return r; },
    "planner.members.update": (s,i) => { var {id,...v}=i; var r=db.updateMember(s,id,v); publish(); return r; },
    "planner.members.remove": (s,i) => { var r=db.removeMember(s,i.id); publish(); return r; },
    "planner.events.list": (s,i) => db.listEvents(s, i && i.from, i && i.to),
    "planner.events.create": (s,i) => { var r=db.insertEvent(s,i); publish(); return r; },
    "planner.events.update": (s,i) => { var {id,...v}=i; var r=db.updateEvent(s,id,v); publish(); return r; },
    "planner.events.remove": (s,i) => { var r=db.removeEvent(s,i.id); publish(); return r; },
    "planner.tasks.list": (s) => db.listTasks(s),
    "planner.tasks.create": (s,i) => { var r=db.insertTask(s,i); publish(); return r; },
    "planner.tasks.update": (s,i) => { var {id,...v}=i; var r=db.updateTask(s,id,Object.assign({},v,{completedAt:v.status==="done"?Date.now():null})); publish(); return r; },
    "planner.tasks.toggle": (s,i) => { var cur=db.getTask(s,i.id);
      var r=db.updateTask(s,i.id,{status:i.status,completedAt:i.status==="done"?Date.now():null});
      var cad = cur && ["daily","weekly","monthly"].includes(cur.recurrence) ? cur.recurrence : null;
      if (cur && cur.status==="open" && i.status==="done" && cad && cur.dueAt)
        db.insertTask(s,{title:cur.title,description:cur.description,dueAt:nextOccurrence(cur.dueAt,cad),priority:cur.priority,status:"open",memberId:cur.memberId,points:cur.points,recurrence:cur.recurrence});
      publish(); return r; },
    "planner.tasks.remove": (s,i) => { var r=db.removeTask(s,i.id); publish(); return r; },
    "planner.tasks.clearCompleted": (s) => { var r=db.clearCompleted(s); publish(); return r; },
    "household.lists.list": (s) => db.listLists(s),
    "household.lists.create": (s,i) => { var r=db.insertList(s,i); publish(); return r; },
    "household.lists.update": (s,i) => { var {id,...v}=i; var r=db.updateList(s,id,v); publish(); return r; },
    "household.lists.toggle": (s,i) => { var r=db.updateList(s,i.id,{status:i.status}); publish(); return r; },
    "household.lists.remove": (s,i) => { var r=db.removeList(s,i.id); publish(); return r; },
    "household.lists.clearDone": (s) => { var r=db.clearDone(s); publish(); return r; },
    "household.meals.list": (s,i) => db.listMeals(s, i && i.dateKey),
    "household.meals.create": (s,i) => { var r=db.insertMeal(s,i); publish(); return r; },
    "household.meals.update": (s,i) => { var {id,...v}=i; var r=db.updateMeal(s,id,v); publish(); return r; },
    "household.meals.remove": (s,i) => { var r=db.removeMeal(s,i.id); publish(); return r; },
    "household.meals.addIngredientsToList": (s,i) => { var items=String(i.ingredients).split(/[\n,]+/).map(x=>x.trim()).filter(Boolean);
      for (var t of items) db.insertList(s,{title:t,category:"grocery",status:"open"}); publish(); return {count:items.length}; },
    "household.display.list": (s) => db.listDisplay(s).map(sanitize),
    "household.display.get": async (s,i) => { var setting=db.getDisplay(s,i.screenKey);
      if(!setting){ await db.upsertDisplay(s,{screenKey:i.screenKey,screenName:"Calendar Display",sleepStart:"22:00",sleepEnd:"06:30",sleepEnabled:1,lockPin:"",lastSeenAt:Date.now()}); }
      else { await db.upsertDisplay(s,Object.assign({},setting,{lastSeenAt:Date.now()})); }
      return sanitize(db.getDisplay(load(), i.screenKey)); },
    "household.display.verifyPin": async (s,i) => { var setting=db.getDisplay(s,i.screenKey);
      var stored = setting && setting.lockPin;
      if (!stored) return { ok: false };
      if (String(stored).startsWith("$sha256$")) { var salt=stored.split("$")[2];
        return { ok: (await hashPin(String(i.pin), salt)) === stored, lockPinSet: true }; }
      return { ok: false, lockPinSet: true }; },
    "household.display.save": async (s,i) => { var r=await db.upsertDisplay(s, Object.assign({}, i,
      { sleepEnabled: i.sleepEnabled ? 1 : 0, lastSeenAt: Date.now() })); publish();
      return sanitize(db.getDisplay(load(), i.screenKey)) || r; }
  };

  // ---- superjson subset + tRPC wire (same as BookedUp mobile) ----
  function sjSerialize(value) { var values={};
    function walk(v,path){ if(v instanceof Date){values[path.join(".")]=["Date"];return v.toISOString();}
      if(v===undefined){values[path.join(".")]=["undefined"];return null;}
      if(Array.isArray(v))return v.map((x,i)=>walk(x,path.concat(i)));
      if(v&&typeof v==="object"){var o={};for(var k of Object.keys(v))o[k]=walk(v[k],path.concat(k));return o;} return v; }
    var json=walk(value,[]), out={json};
    if("" in values){ var rt=values[""]; delete values[""];
      out.meta={values:Object.keys(values).length?[rt[0],values]:rt}; }
    else if(Object.keys(values).length) out.meta={values};
    return out; }
  function sjDeserialize(payload){ if(!payload||typeof payload!=="object"||!("json" in payload))return undefined;
    var result=payload.json, values=payload.meta&&payload.meta.values;
    function applyType(v,t){return t==="Date"?new Date(v):t==="undefined"?undefined:v;}
    function applyMap(map){ for(var path of Object.keys(map)){ var type=map[path][0];
      if(path===""){result=applyType(result,type);continue;}
      var parts=path.split("."),parent=result;
      for(var i=0;i<parts.length-1;i++)parent=parent[parts[i]];
      parent[parts[parts.length-1]]=applyType(parent[parts[parts.length-1]],type); } }
    if(Array.isArray(values)){ result=applyType(result,values[0]); if(values[1])applyMap(values[1]); }
    else if(values) applyMap(values);
    return result; }

  async function dispatch(url, method, bodyText) {
    var match = url.pathname.match(/\/api\/trpc\/(.+)$/);
    var paths = decodeURIComponent(match[1]).split(",");
    var isBatch = url.searchParams.get("batch") === "1";
    var inputs = {};
    try { if (method === "GET") { var raw = url.searchParams.get("input"); if (raw) inputs = JSON.parse(raw); }
      else if (bodyText) inputs = JSON.parse(bodyText); } catch (e) { inputs = {}; }
    var results = await Promise.all(paths.map(async function (path, i) {
      var input = sjDeserialize(isBatch ? inputs[String(i)] : inputs);
      var fn = procedures[path];
      if (!fn) return { error: sjSerialize({ message:'No procedure found on path "'+path+'"', code:-32004,
        data:{code:"NOT_FOUND",httpStatus:404,path} }) };
      try { return { result: { data: sjSerialize(await fn(load(), input || {})) } }; }
      catch (e) { return { error: sjSerialize({ message: e && e.message ? e.message : "Unknown error",
        code:-32603, data:{code:"INTERNAL_SERVER_ERROR",httpStatus:500,path} }) }; }
    }));
    return isBatch ? results : results[0];
  }

  var realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    var urlStr = typeof input === "string" ? input : (input && input.url) || "";
    var url;
    try { url = new URL(urlStr, window.location.href); } catch (e) { return realFetch(input, init); }
    if (!/\/api\/trpc\//.test(url.pathname)) return realFetch(input, init);
    var method = ((init && init.method) || (typeof input !== "string" && input.method) || "GET").toUpperCase();
    var bodyText = init && typeof init.body === "string" ? init.body : null;
    var payload = await dispatch(url, method, bodyText);
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  // Hide desktop-only LAN sharing UI: mobile has no server to share.
  function hideLan() {
    document.querySelectorAll("button, a").forEach(function (el) {
      if (/share on lan|scan to join|lan access/i.test(el.textContent || "")) el.style.display = "none";
    });
  }
  new MutationObserver(hideLan).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", hideLan);
})();
