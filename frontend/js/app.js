// frontend/js/app.js  — SmartGrid AI full app
'use strict';

const ST = {
  feature:1, liveData:[], evReduced:false, reroute:'normal',
  callingId:null, callActive:false, disconnected:null,
  mapInstance:null, targetLine:null, charts:{},
  priorityQueue:[], callQueueRunning:false,
  dispatchLog:[], faultApplied:null,
  lastStatus:{}, // tracks last known status per line for SMS
};

/* ── HELPERS ─────────────────────────────────────────────────────────────────── */
const rc = r => r>85?'var(--danger)':r>60?'var(--warn)':'var(--green)';
const vc = v => (v<202||v>238)?'var(--danger)':(v<210)?'var(--warn)':'var(--green)';
const lc = l => l>90?'var(--danger)':l>75?'var(--warn)':'var(--green)';
const rnd = (n,d=1) => Number(n).toFixed(d);
const ts  = () => new Date().toLocaleTimeString();

function haversine(lat1,lon1,lat2,lon2){
  const R=6371,dL=(lat2-lat1)*Math.PI/180,dl=(lon2-lon1)*Math.PI/180;
  const a=Math.sin(dL/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dl/2)**2;
  return R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
}

// ── SMS NOTIFICATIONS (Fast2SMS via backend proxy) ─────────────────────────
async function sendSmsToElectricians(message){
  if(!message) return;
  try{
    const res = await fetch('/api/notify/electricians',{
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body: JSON.stringify({ message }),
    });
    if(!res.ok){
      console.error('SMS proxy failed', await res.text());
    }
  }catch(e){
    console.error('SMS error', e);
  }
}

function updateLineStatusNotifications(lines){
  if(!lines || !Array.isArray(lines)) return;
  ST.lastStatus = ST.lastStatus || {};
  lines.forEach(ln=>{
    const id = ln.line_id;
    if(!id) return;
    const prev = ST.lastStatus[id];
    const curr = ln.status;
    if(prev !== 'critical' && curr === 'critical'){
      const msg = `ALERT: Fault detected on ${id}. Risk ${ln.risk_pct}% (V=${ln.voltage}V, Load=${ln.load_pct}%).`;
      sendSmsToElectricians(msg);
    } else if(prev === 'critical' && curr !== 'critical'){
      const msg = `UPDATE: Fault on ${id} cleared. Status now ${String(curr||'ok').toUpperCase()}.`;
      setTimeout(()=>{ sendSmsToElectricians(msg); }, 5000); // few "minutes" simulated as seconds
    }
    ST.lastStatus[id] = curr;
  });
}

/* ── ALARM — deep bass sound ──────────────────────────────────────────────────── */
function playAlarm(loop=false){
  try{
    const ac=window._ac||(window._ac=new(window.AudioContext||window.webkitAudioContext)());
    const play=()=>{
      const o=ac.createOscillator(), g=ac.createGain(), o2=ac.createOscillator(), g2=ac.createGain();
      // Low bass siren
      o.type='sine'; o.frequency.setValueAtTime(120,ac.currentTime); o.frequency.linearRampToValueAtTime(80,ac.currentTime+.3);
      o.frequency.linearRampToValueAtTime(120,ac.currentTime+.6);
      g.gain.setValueAtTime(.7,ac.currentTime); g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+.8);
      o.connect(g); g.connect(ac.destination); o.start(ac.currentTime); o.stop(ac.currentTime+.8);
      // Mid tone layer
      o2.type='sawtooth'; o2.frequency.setValueAtTime(220,ac.currentTime);
      g2.gain.setValueAtTime(.3,ac.currentTime); g2.gain.exponentialRampToValueAtTime(.001,ac.currentTime+.5);
      o2.connect(g2); g2.connect(ac.destination); o2.start(ac.currentTime); o2.stop(ac.currentTime+.5);
    };
    play();
    if(loop){ window._alarmTimer=setInterval(play,900); }
  }catch(e){}
}
function stopAlarm(){ clearInterval(window._alarmTimer); }

/* ── NAVIGATION ──────────────────────────────────────────────────────────────── */
function go(n){
  ST.feature=n;
  document.querySelectorAll('.nav-item').forEach(el=>el.classList.toggle('active',+el.dataset.f===n));
  if(ST.mapInstance){ try{ST.mapInstance.remove();}catch(e){} ST.mapInstance=null; }
  Object.values(ST.charts).forEach(c=>{ try{c.destroy();}catch(e){} }); ST.charts={};
  renderFeature();
}
window.go=go;

async function renderFeature(){
  const fns=[null,f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12];
  document.getElementById('content').innerHTML='<div class="loading-screen"><div class="loader-ring"></div></div>';
  try{ await fns[ST.feature](); }
  catch(e){ document.getElementById('content').innerHTML=`<div class="panel"><div class="alert alert-danger">⚠ ${e.message}</div></div>`; }
}

/* ══════════════════════════════════════════════════════════════════════════════
   F1 — RISK DETECTION  (with temp, rainfall, wind, line age + deep alarm)
══════════════════════════════════════════════════════════════════════════════ */
async function f1(){
  const {data, manualFault} = await API.getLive();
  ST.liveData=data;
  const crits=data.filter(l=>l.status==='critical');
  const warns=data.filter(l=>l.status==='warn');
  updateLineStatusNotifications(data);
  // Alarm beeps whenever a critical risk is present (Feature 1 only)
  if(crits.length){ playAlarm(true); } else { stopAlarm(); }

  const lines = await API.getLines();

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Power Line Failure Risk Detection</div>
      <div class="ps">AI monitors voltage, current, load, temperature, rainfall, wind speed & line age</div></div>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="fid">F-01</span>
        <select id="apply-line" class="sg-select" style="font-size:10px;padding:3px 8px">
          ${data.map(l=>`<option value="${l.line_id}">${l.line_id}</option>`).join('')}
        </select>
        <button class="btn btn-danger btn-sm" onclick="applyFault()">⚡ APPLY FAULT</button>
        <button class="btn btn-green btn-sm" onclick="clearFault()">✔ randomize</button>
      </div>
    </div>
    ${manualFault?`<div class="alert alert-danger" style="margin-bottom:10px"><span class="blink" style="color:var(--danger)">⚡</span><strong style="color:var(--danger)">MANUAL FAULT ACTIVE ON ${manualFault}</strong> — Simulated critical condition applied</div>`:''}
    <div class="g2">${data.map(lineCard).join('')}</div>
    <div style="margin-top:12px"><canvas id="riskChart" height="80"></canvas></div>
  </div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
    <div class="panel">
      <div class="pt" style="margin-bottom:10px">🌡 ENVIRONMENT — GOOD CONDITION</div>
      ${envGoodPanel(data)}
    </div>
    <div class="panel">
      <div class="pt" style="margin-bottom:10px;color:var(--danger)">⚠ ENVIRONMENT — RISK CONDITION</div>
      ${envRiskPanel(data)}
    </div>
  </div>
  ${crits.length?`<div class="alert alert-danger"><span class="blink" style="font-size:18px;color:var(--danger)">🔊</span>
    <div><strong style="color:var(--danger);font-size:14px">CRITICAL ALARM ACTIVE</strong> — ${crits.map(l=>l.line_id).join(', ')} at critical risk. Deep alarm sounding.</div>
  </div>`:'<div class="alert alert-ok">✔ All lines within safe parameters. No alarms.</div>'}`;

  const ctx=document.getElementById('riskChart');
  if(ctx){
    ST.charts.risk=new Chart(ctx,{type:'bar',data:{
      labels:data.map(l=>l.line_id),
      datasets:[{label:'Risk %',data:data.map(l=>l.risk_pct),
        backgroundColor:data.map(l=>l.risk_pct>85?'rgba(239,68,68,.8)':l.risk_pct>60?'rgba(245,158,11,.8)':'rgba(16,185,129,.8)'),
        borderRadius:3,borderSkipped:false}]
    },options:{responsive:true,maintainAspectRatio:false,
      plugins:{legend:{display:false}},
      scales:{x:{ticks:{color:'#4a6080',font:{size:10}},grid:{color:'rgba(22,33,64,.6)'}},
              y:{min:0,max:100,ticks:{color:'#4a6080',font:{size:10}},grid:{color:'rgba(22,33,64,.6)'}}}}});
  }
}

function lineCard(ln){
  const cc=ln.status==='critical'?'crit':ln.status==='warn'?'warn':'';
  return `<div class="line-card ${cc}">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
      <span style="font-size:13px;font-weight:700;color:${rc(ln.risk_pct)}">${ln.line_id}</span>
      <span class="badge ${ln.status==='critical'?'b-danger':ln.status==='warn'?'b-warn':'b-ok'}">${ln.status.toUpperCase()}</span>
    </div>
    <div class="mrow"><span class="ml">Voltage</span><span class="mv" style="color:${vc(ln.voltage)}">${ln.voltage}V</span></div>
    <div class="mrow"><span class="ml">Current</span><span class="mv">${ln.current_a}A</span></div>
    <div class="mrow"><span class="ml">Load</span><span class="mv" style="color:${lc(ln.load_pct)}">${ln.load_pct}%</span></div>
    <div class="mrow"><span class="ml">🌡 Temp</span><span class="mv" style="color:${ln.temperature>38?'var(--danger)':ln.temperature>32?'var(--warn)':'var(--green)'}">${ln.temperature}°C</span></div>
    <div class="mrow"><span class="ml">🌧 Rainfall</span><span class="mv" style="color:${ln.rainfall>15?'var(--danger)':ln.rainfall>8?'var(--warn)':'var(--green)'}">${ln.rainfall}mm</span></div>
    <div class="mrow"><span class="ml">💨 Wind</span><span class="mv" style="color:${ln.wind_speed>40?'var(--danger)':ln.wind_speed>25?'var(--warn)':'var(--green)'}">${ln.wind_speed}km/h</span></div>
    <div class="mrow" style="border:0"><span class="ml">🔧 Line Age</span><span class="mv" style="color:${ln.line_age>15?'var(--danger)':ln.line_age>10?'var(--warn)':'var(--green)'}">${ln.line_age} yrs</span></div>
    <div class="pbar"><div class="pfill" style="width:${ln.risk_pct}%;background:${rc(ln.risk_pct)}"></div></div>
    <div style="font-family:var(--mono);font-size:11px;color:${rc(ln.risk_pct)};margin-top:4px;text-align:right">RISK: ${ln.risk_pct}%</div>
  </div>`;
}

function envGoodPanel(data){
  const best=data.reduce((a,b)=>a.risk_pct<b.risk_pct?a:b);
  return `<div class="stat-card" style="text-align:left;background:rgba(16,185,129,.06);border-color:var(--green)">
    <div style="color:var(--green);font-weight:700;font-size:13px;margin-bottom:8px">✔ ${best.line_id} — OPTIMAL</div>
    ${[['🌡 Temperature',best.temperature+'°C','var(--green)'],['🌧 Rainfall',best.rainfall+'mm','var(--green)'],['💨 Wind Speed',best.wind_speed+'km/h','var(--green)'],['🔧 Line Age',best.line_age+' yrs','var(--green)'],['📊 Risk',best.risk_pct+'%','var(--green)']].map(([l,v,c])=>`
    <div class="mrow"><span class="ml">${l}</span><span class="mv" style="color:${c}">${v}</span></div>`).join('')}
    <div style="margin-top:8px;font-size:11px;color:var(--green)">All environmental parameters within safe operating range. Line performing nominally.</div>
  </div>`;
}

function envRiskPanel(data){
  const worst=data.reduce((a,b)=>a.risk_pct>b.risk_pct?a:b);
  const reasons=[];
  if(worst.temperature>38) reasons.push(`High temp ${worst.temperature}°C (threshold 38°C)`);
  if(worst.rainfall>15)    reasons.push(`Heavy rainfall ${worst.rainfall}mm (threshold 15mm)`);
  if(worst.wind_speed>40)  reasons.push(`High wind ${worst.wind_speed}km/h (threshold 40km/h)`);
  if(worst.line_age>15)    reasons.push(`Aged line ${worst.line_age} years (threshold 15 yrs)`);
  if(!reasons.length)      reasons.push(`High electrical load ${worst.load_pct}%`,`Voltage deviation ${worst.voltage}V`);
  return `<div class="stat-card" style="text-align:left;background:rgba(239,68,68,.06);border-color:var(--danger)">
    <div style="color:var(--danger);font-weight:700;font-size:13px;margin-bottom:8px">⚠ ${worst.line_id} — HIGH RISK</div>
    ${[['🌡 Temperature',worst.temperature+'°C',worst.temperature>38?'var(--danger)':'var(--warn)'],
       ['🌧 Rainfall',worst.rainfall+'mm',worst.rainfall>15?'var(--danger)':'var(--warn)'],
       ['💨 Wind Speed',worst.wind_speed+'km/h',worst.wind_speed>40?'var(--danger)':'var(--warn)'],
       ['🔧 Line Age',worst.line_age+' yrs',worst.line_age>15?'var(--danger)':'var(--warn)'],
       ['📊 Risk',worst.risk_pct+'%','var(--danger)']].map(([l,v,c])=>`
    <div class="mrow"><span class="ml">${l}</span><span class="mv" style="color:${c}">${v}</span></div>`).join('')}
    <div style="margin-top:8px;font-size:11px;color:var(--danger)">Risk factors: ${reasons.join(' · ')}</div>
  </div>`;
}

window.applyFault = async function(){
  const id=document.getElementById('apply-line').value;
  await API.applyFault(id); ST.faultApplied=id;
  renderFeature();
};
window.clearFault = async function(){
  await API.clearFault(); ST.faultApplied=null;
  stopAlarm(); renderFeature();
};

/* ══════════════════════════════════════════════════════════════════════════════
   F2 — RECOMMENDATIONS  (threshold check + map route inline)
══════════════════════════════════════════════════════════════════════════════ */
async function f2(){
  const [{data:live}] = await Promise.all([API.getLive()]);
  const threshold=70;
  const atRisk=live.filter(l=>l.risk_pct>=threshold);
  const safe=live.filter(l=>l.risk_pct<threshold);

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">AI Recommendations Engine</div>
    <div class="ps">Triggers when risk ≥ ${threshold}% — shows cause analysis & route</div></div><span class="fid">F-02</span></div>

    ${atRisk.length===0?`<div class="alert alert-ok">✔ All lines below ${threshold}% risk threshold. No recommendations needed.</div>`:''}

    ${atRisk.map(ln=>{
      const causes=buildCauses(ln);
      const top=causes.reduce((a,b)=>a.pct>b.pct?a:b);
      const reasons=buildReasons(ln);
      return `<div class="rec ${ln.status==='critical'?'urgent':''}">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:6px">
          <span style="font-weight:700;font-size:14px;color:${ln.status==='critical'?'var(--danger)':'var(--warn)'}">
            ${ln.status==='critical'?'⚡ EMERGENCY INSPECT':'🔧 SCHEDULE INSPECT'}: ${ln.line_id} — Pole ${ln.pole}
          </span>
          <span class="badge ${ln.status==='critical'?'b-danger':'b-warn'}">Risk ${ln.risk_pct}%  ≥  Threshold ${threshold}%</span>
        </div>
        <div style="font-size:11px;color:var(--muted);margin-bottom:6px;font-weight:700;letter-spacing:1px">WHY THIS RISK OCCURRED:</div>
        ${reasons.map(r=>`<div style="font-size:12px;padding:3px 0;color:var(--text)">→ ${r}</div>`).join('')}
        <div style="margin:10px 0;display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px">
          ${causes.map(c=>`<div style="text-align:center;background:rgba(0,0,0,.3);border-radius:4px;padding:8px;border:1px solid ${c.color}40">
            <div style="font-size:18px;font-weight:700;color:${c.color}">${c.pct}%</div>
            <div style="font-size:10px;color:var(--muted);margin-top:2px">${c.name}</div>
            <div class="pbar"><div class="pfill" style="width:${c.pct}%;background:${c.color}"></div></div>
          </div>`).join('')}
        </div>
        <div style="padding:8px 10px;background:rgba(0,200,240,.07);border-radius:3px;font-size:12px;color:var(--accent);margin-bottom:10px">
          🧠 AI: Primary cause — <strong>${top.name} (${top.pct}%)</strong>. Deploy crew to ${ln.line_id} Pole ${ln.pole}, Sector ${ln.sector}.
        </div>
        <button class="btn btn-info btn-sm" onclick="goMapRec('${ln.line_id}')">🗺️ SHOW MAP ROUTE TO ${ln.line_id}</button>
        <div id="maprec-${ln.line_id.replace('-','_')}" style="margin-top:10px"></div>
      </div>`;
    }).join('')}

    <div style="margin-top:16px;border-top:1px solid var(--border);padding-top:14px">
      <div class="pt" style="margin-bottom:10px;color:var(--green)">✔ GOOD CONDITION LINES (Risk &lt; ${threshold}%)</div>
      <div class="g2">${safe.map(ln=>`<div class="stat-card" style="background:rgba(16,185,129,.05);border-color:rgba(16,185,129,.3)">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="color:var(--green);font-weight:700">${ln.line_id}</span>
          <span class="badge b-ok">${ln.risk_pct}% RISK</span>
        </div>
        <div class="mrow"><span class="ml">Voltage</span><span class="mv" style="color:var(--green)">${ln.voltage}V</span></div>
        <div class="mrow" style="border:0"><span class="ml">Load</span><span class="mv" style="color:var(--green)">${ln.load_pct}%</span></div>
        <div style="font-size:11px;color:var(--green);margin-top:4px">✔ No action required</div>
      </div>`).join('')}</div>
    </div>
  </div>`;
}

function buildCauses(ln){
  const c=[
    {name:'Storm Damage',    pct:0,color:'#a78bfa'},
    {name:'Tree Contact',    pct:0,color:'var(--green)'},
    {name:'Equipment Fail',  pct:0,color:'var(--warn)'},
    {name:'Overload',        pct:0,color:'var(--danger)'},
  ];
  const weights=[
    Math.max(1,(ln.rainfall>15?35:ln.rainfall>8?20:5)+(ln.wind_speed>40?25:ln.wind_speed>25?10:2)),
    Math.max(1,ln.wind_speed>30?20:8),
    Math.max(1,(ln.line_age>15?30:ln.line_age>10?15:5)+(ln.temperature>38?10:0)),
    Math.max(1,(ln.load_pct>85?35:ln.load_pct>70?18:5)),
  ];
  const sum=weights.reduce((a,b)=>a+b,0);
  weights.forEach((w,i)=>c[i].pct=Math.round(w/sum*100));
  return c;
}

function buildReasons(ln){
  const r=[];
  if(ln.voltage<210||ln.voltage>230) r.push(`Voltage deviation: ${ln.voltage}V (safe range 210–230V)`);
  if(ln.load_pct>75)  r.push(`High load: ${ln.load_pct}% of capacity (threshold 75%)`);
  if(ln.temperature>35) r.push(`Elevated temperature: ${ln.temperature}°C — increases conductor resistance`);
  if(ln.rainfall>10)  r.push(`Rainfall: ${ln.rainfall}mm — risk of insulator flashover`);
  if(ln.wind_speed>30) r.push(`Wind speed: ${ln.wind_speed}km/h — conductor galloping risk`);
  if(ln.line_age>10)  r.push(`Line age: ${ln.line_age} years — degraded insulation and connectors`);
  if(!r.length)       r.push(`Combined load and voltage instability detected`);
  return r;
}

window.goMapRec = async function(lineId){
  const divId='maprec-'+lineId.replace('-','_');
  const el=document.getElementById(divId);
  if(!el) return;
  el.innerHTML='<div style="font-size:11px;color:var(--muted);padding:8px">Loading map…</div>';
  ST.targetLine=lineId;
  const {data:md}=await API.getMapData();
  const {lines,electricians,substation}=md;
  const target=lines.find(l=>l.line_id===lineId)||lines[0];
  // Sort electricians by distance to fault (priority queue)
  const sorted=[...electricians].sort((a,b)=>haversine(a.lat,a.lng,target.lat,target.lng)-haversine(b.lat,b.lng,target.lat,target.lng));
  const crew=sorted[0];
  const dist=haversine(crew.lat,crew.lng,target.lat,target.lng);
  el.innerHTML=`
    <div style="background:rgba(0,200,240,.06);border:1px solid rgba(0,200,240,.25);border-radius:5px;padding:10px;font-size:12px">
      <div style="font-weight:700;color:var(--accent);margin-bottom:6px">📍 ROUTE: ${crew.name} → ${lineId}</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:8px">
        <span style="color:var(--accent)">📏 ${rnd(dist,2)} km (shortest)</span>
        <span style="color:var(--muted)">⏱ ~${Math.ceil(dist*3)} min ETA</span>
        <span class="badge b-ok">PRIORITY-1 CREW</span>
      </div>
      <div style="font-size:11px;color:var(--muted)">Start: ${crew.name} (${crew.zone}) → Pole ${target.pole}, Sector ${target.sector}, ${lineId}</div>
      <div style="font-size:11px;color:var(--warn);margin-top:4px">⚠ Fault location on map shown in red. Follow shortest path (blue line).</div>
      <div id="mini-map-${lineId.replace('-','_')}" style="height:200px;margin-top:8px;border-radius:4px;overflow:hidden;border:1px solid var(--border)"></div>
    </div>`;
  setTimeout(()=>renderMiniMap('mini-map-'+lineId.replace('-','_'),target,crew,lines,substation),100);
};

function renderMiniMap(containerId,target,crew,lines,substation){
  const el=document.getElementById(containerId);
  if(!el) return;
  const map=L.map(containerId,{zoomControl:false,scrollWheelZoom:false}).setView([target.lat,target.lng],14);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OSM',maxZoom:18}).addTo(map);
  // Fault location — RED marker
  const faultIcon=L.divIcon({html:`<div style="width:18px;height:18px;border-radius:50%;background:#ef4444;border:3px solid #fff;box-shadow:0 0 10px #ef4444"></div>`,iconSize:[18,18],iconAnchor:[9,9],className:''});
  L.marker([target.lat,target.lng],{icon:faultIcon}).addTo(map).bindPopup(`<b style="color:#ef4444">⚠ FAULT: ${target.line_id}</b><br>Pole ${target.pole}`);
  // Crew — blue
  const crewIcon=L.divIcon({html:`<div style="width:14px;height:14px;background:#3b82f6;border:2px solid #fff;border-radius:3px;transform:rotate(45deg)"></div>`,iconSize:[14,14],iconAnchor:[7,7],className:''});
  L.marker([crew.lat,crew.lng],{icon:crewIcon}).addTo(map).bindPopup(`<b>👷 ${crew.name}</b>`);
  // Route — blue direct line
  L.polyline([[crew.lat,crew.lng],[target.lat,target.lng]],{color:'#3b82f6',weight:4,opacity:.9}).addTo(map);
  // Fault segment in RED
  L.polyline([[target.lat-0.003,target.lng-0.003],[target.lat,target.lng],[target.lat+0.003,target.lng+0.002]],{color:'#ef4444',weight:5,opacity:.9,dashArray:'8,4'}).addTo(map);
  map.fitBounds([[crew.lat,crew.lng],[target.lat,target.lng]],{padding:[20,20]});
  setTimeout(()=>{ try{map.invalidateSize();}catch(e){} },200);
}

/* ══════════════════════════════════════════════════════════════════════════════
   F3 — MAP ROUTE (standalone full map)
══════════════════════════════════════════════════════════════════════════════ */
async function f3(){
  const {data:md}=await API.getMapData();
  const {lines,electricians,substation}=md;
  const targetLine=ST.targetLine?lines.find(l=>l.line_id===ST.targetLine):lines.find(l=>l.status==='critical')||lines[0];
  const sorted=[...electricians].sort((a,b)=>haversine(a.lat,a.lng,targetLine.lat,targetLine.lng)-haversine(b.lat,b.lng,targetLine.lat,targetLine.lng));

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Navigation Map — Fault Location & Crew Routing</div>
    <div class="ps">Shortest path routing · Fault shown in red · Crew route in blue</div></div><span class="fid">F-03</span></div>
    <div style="display:flex;gap:10px;margin-bottom:12px;flex-wrap:wrap;align-items:center">
      <label style="font-size:11px;color:var(--muted);text-transform:uppercase">Target Line:</label>
      <select id="line-sel" class="sg-select" onchange="updateMapLine(this.value)">
        ${lines.map(l=>`<option value="${l.line_id}" ${l.line_id===targetLine.line_id?'selected':''}>${l.line_id} (Risk:${l.risk_pct||0}%)</option>`).join('')}
      </select>
      <label style="font-size:11px;color:var(--muted);text-transform:uppercase">Crew:</label>
      <select id="crew-sel" class="sg-select" onchange="updateMapCrew(this.value)">
        ${sorted.map((e,i)=>`<option value="${electricians.indexOf(e)}">${e.name} — ${rnd(haversine(e.lat,e.lng,targetLine.lat,targetLine.lng),2)}km away</option>`).join('')}
      </select>
    </div>
    <div style="position:relative;">
      <div id="map"></div>
      <div class="map-overlay">
        <div class="map-legend">
          <div class="map-legend-title">Legend</div>
          <div style="display:flex;flex-direction:column;gap:4px;font-size:11px">
            <div style="display:flex;align-items:center;gap:6px"><span style="width:14px;height:3px;background:#3b82f6;display:inline-block;border-radius:2px"></span>Crew route (blue)</div>
            <div style="display:flex;align-items:center;gap:6px"><span style="width:14px;height:2px;border-top:2px dashed #ef4444;display:inline-block"></span>Fault segment (red)</div>
            <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#ef4444;display:inline-block"></span>Critical fault</div>
            <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#10b981;display:inline-block"></span>Safe line</div>
            <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:3px;background:#3b82f6;display:inline-block;transform:rotate(45deg)"></span>Electrician</div>
            <div style="display:flex;align-items:center;gap:6px"><span style="width:10px;height:10px;border-radius:50%;background:#00c8f0;display:inline-block"></span>Substation</div>
          </div>
        </div>
      </div>
    </div>
    <div id="route-details" style="margin-top:12px"></div>
  </div>`;

  window._mapLines=lines; window._mapElec=electricians; window._mapSubstation=substation;
  setTimeout(()=>initFullMap(targetLine,sorted[0],lines,electricians,substation),100);
}

function initFullMap(targetLine,crew,lines,electricians,substation){
  if(ST.mapInstance){ try{ST.mapInstance.remove();}catch(e){} }
  const mapEl=document.getElementById('map');
  if(!mapEl) return;
  const map=L.map('map',{zoomControl:true,scrollWheelZoom:true}).setView([11.030,77.028],13);
  ST.mapInstance=map;
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OSM',maxZoom:18}).addTo(map);

  // Substation
  const si=L.divIcon({html:`<div style="width:20px;height:20px;border-radius:50%;background:#00c8f0;border:3px solid #fff;box-shadow:0 0 12px #00c8f0"></div>`,iconSize:[20,20],iconAnchor:[10,10],className:''});
  L.marker([substation.lat,substation.lng],{icon:si}).addTo(map).bindPopup(`<b>⚡ ${substation.name}</b>`);

  // All lines
  lines.forEach(ln=>{
    const risk=ln.risk_pct||0;
    const color=risk>85?'#ef4444':risk>60?'#f59e0b':'#10b981';
    const isTarget=ln.line_id===targetLine.line_id;
    const sz=isTarget?22:14;
    const html=isTarget
      ?`<div style="width:${sz}px;height:${sz}px;border-radius:50%;background:#ef4444;border:3px solid #fff;box-shadow:0 0 14px #ef4444;animation:pulse 1s infinite"></div>`
      :`<div style="width:${sz}px;height:${sz}px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 0 8px ${color}"></div>`;
    const ic=L.divIcon({html,iconSize:[sz,sz],iconAnchor:[sz/2,sz/2],className:''});
    L.marker([ln.lat,ln.lng],{icon:ic}).addTo(map)
     .bindPopup(`<b>${ln.line_id}</b><br>Pole ${ln.pole}·Sector ${ln.sector}<br>Risk:<b style="color:${color}">${risk}%</b>`);
  });

  // Electricians
  electricians.forEach((e,i)=>{
    const ic=L.divIcon({html:`<div style="width:14px;height:14px;background:#3b82f6;border:2px solid #fff;border-radius:3px;transform:rotate(45deg)"></div>`,iconSize:[14,14],iconAnchor:[7,7],className:''});
    L.marker([e.lat,e.lng],{icon:ic}).addTo(map).bindPopup(`<b>👷 ${e.name}</b><br>${e.phone}<br>${e.status}`);
  });

  map._routeLayers=[];
  drawFullRoutes(map,targetLine,crew,substation);
  setTimeout(()=>{ try{map.invalidateSize();}catch(e){} },200);
}

function drawFullRoutes(map,targetLine,crew,substation){
  if(map._routeLayers){ map._routeLayers.forEach(l=>{ try{map.removeLayer(l);}catch(e){} }); map._routeLayers=[]; }
  const from=[crew.lat,crew.lng], to=[targetLine.lat,targetLine.lng], sub=[substation.lat,substation.lng];
  const d1=haversine(crew.lat,crew.lng,targetLine.lat,targetLine.lng);
  const d2=haversine(crew.lat,crew.lng,substation.lat,substation.lng)+haversine(substation.lat,substation.lng,targetLine.lat,targetLine.lng);

  // Primary route — BLUE
  const r1=L.polyline([from,to],{color:'#3b82f6',weight:5,opacity:.9}).addTo(map);
  // Alternate via substation — amber dashed
  const r2=L.polyline([from,sub,to],{color:'#f59e0b',weight:3,opacity:.65,dashArray:'10,7'}).addTo(map);
  // Fault segment — RED dashed
  const r3=L.polyline([[targetLine.lat-0.004,targetLine.lng-0.003],[targetLine.lat,targetLine.lng],[targetLine.lat+0.004,targetLine.lng+0.003]],{color:'#ef4444',weight:5,opacity:.9,dashArray:'8,4'}).addTo(map);
  // Distance label
  const mid=[(crew.lat+targetLine.lat)/2,(crew.lng+targetLine.lng)/2];
  const r4=L.marker(mid,{interactive:false,icon:L.divIcon({html:`<div style="background:#3b82f6;color:#fff;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;font-family:monospace;white-space:nowrap">${rnd(d1,2)} km</div>`,className:''})}).addTo(map);
  map._routeLayers=[r1,r2,r3,r4];
  map.fitBounds(L.latLngBounds([from,to,sub]),{padding:[50,50]});

  const det=document.getElementById('route-details');
  if(det){
    const faster=d1<=d2;
    det.innerHTML=`<div class="g2">
      <div style="background:rgba(59,130,246,.08);border:1px solid rgba(59,130,246,.3);border-radius:5px;padding:12px">
        <div style="font-size:10px;letter-spacing:1.5px;color:#3b82f6;margin-bottom:8px;font-weight:700">🔵 PRIMARY ROUTE — DIRECT (BLUE)</div>
        <div class="route-step"><span class="step-num">1</span><span>Start: ${crew.name} (${crew.zone})</span></div>
        <div class="route-step"><span class="step-num">2</span><span>Drive to ${targetLine.line_id} Pole ${targetLine.pole}</span></div>
        <div class="route-step"><span class="step-num">3</span><span><span style="color:#ef4444">⚠ Fault segment shown in RED on map</span></span></div>
        <div style="margin-top:8px;display:flex;gap:14px;font-family:var(--mono);font-size:12px;flex-wrap:wrap">
          <span style="color:#3b82f6">📏 ${rnd(d1,2)} km</span><span style="color:var(--muted)">⏱ ~${Math.ceil(d1*3)} min</span>
          ${faster?'<span class="badge b-ok">FASTEST</span>':''}
        </div>
      </div>
      <div style="background:rgba(245,158,11,.06);border:1px solid rgba(245,158,11,.25);border-radius:5px;padding:12px">
        <div style="font-size:10px;letter-spacing:1.5px;color:var(--warn);margin-bottom:8px;font-weight:700">🟡 ALTERNATE — VIA SUBSTATION</div>
        <div class="route-step"><span class="step-num alt">1</span><span>Start: ${crew.name}</span></div>
        <div class="route-step"><span class="step-num alt">2</span><span>Substation-7 (collect equipment)</span></div>
        <div class="route-step"><span class="step-num alt">3</span><span>${targetLine.line_id} Pole ${targetLine.pole}</span></div>
        <div style="margin-top:8px;display:flex;gap:14px;font-family:var(--mono);font-size:12px;flex-wrap:wrap">
          <span style="color:var(--warn)">📏 ${rnd(d2,2)} km</span><span style="color:var(--muted)">⏱ ~${Math.ceil(d2*3)} min</span>
          ${!faster?'<span class="badge b-ok">FASTEST</span>':''}
        </div>
      </div>
    </div>
    <div style="margin-top:10px;background:rgba(0,0,0,.3);border:1px solid var(--border);border-radius:4px;padding:10px;font-size:12px">
      <strong style="color:#3b82f6">AI Navigation:</strong> <span style="color:var(--muted)">Take the <strong style="color:var(--text)">${faster?'Direct (Blue)':'Via Substation (Amber)'}</strong> route. ETA ~${Math.ceil(Math.min(d1,d2)*3)} min. <strong style="color:#ef4444">Red line = fault segment</strong> — approach with caution.</span>
    </div>`;
  }
}

window.updateMapLine=function(lineId){
  ST.targetLine=lineId;
  const ln=window._mapLines.find(l=>l.line_id===lineId)||window._mapLines[0];
  const sorted=[...window._mapElec].sort((a,b)=>haversine(a.lat,a.lng,ln.lat,ln.lng)-haversine(b.lat,b.lng,ln.lat,ln.lng));
  drawFullRoutes(ST.mapInstance,ln,sorted[0],window._mapSubstation);
};
window.updateMapCrew=function(idx){
  const lineId=document.getElementById('line-sel').value;
  const ln=window._mapLines.find(l=>l.line_id===lineId)||window._mapLines[0];
  drawFullRoutes(ST.mapInstance,ln,window._mapElec[parseInt(idx)],window._mapSubstation);
};

/* ══════════════════════════════════════════════════════════════════════════════
   F4 — EMERGENCY CONTACT  (priority queue, auto-call, voice note)
══════════════════════════════════════════════════════════════════════════════ */
async function f4(){
  const [{data:elec},{data:faults},{data:calls}]=await Promise.all([API.getElec(),API.getFaults(),API.getCalls()]);
  const fl=faults[0];
  // Sort by distance to fault (priority queue)
  let sorted=elec;
  if(fl){ sorted=[...elec].sort((a,b)=>haversine(a.lat,a.lng,fl.lat||11.037,fl.lng||77.043)-haversine(b.lat,b.lng,fl.lat||11.037,fl.lng||77.043)); }

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Emergency Contact System — Priority Queue</div>
    <div class="ps">Auto-calls nearest electrician by distance · Priority queue based on shortest distance</div></div><span class="fid">F-04</span></div>
    ${fl?`<div class="alert alert-danger"><span class="blink" style="color:var(--danger);font-size:16px">📡</span>
      <div><strong style="color:var(--danger)">FAULT ACTIVE: ${fl.line_id}</strong><br>
      <span style="font-size:12px">Auto-dispatching nearest available electrician…</span></div>
      <button class="btn btn-warn btn-sm" onclick="autoDispatch()" style="margin-left:auto;flex-shrink:0">⚡ AUTO DISPATCH</button>
    </div>`:'<div class="alert alert-ok">✔ No active faults. System on standby.</div>'}
    <div style="margin-bottom:10px;font-size:11px;color:var(--muted);letter-spacing:1px;text-transform:uppercase">Priority Queue (nearest first):</div>
    <div style="display:flex;flex-direction:column;gap:10px" id="elec-list">
      ${sorted.map((e,qi)=>elecCard(e,qi,fl)).join('')}
    </div>
    <div id="dispatch-log" style="margin-top:12px;background:rgba(0,0,0,.3);border:1px solid var(--border);border-radius:4px;padding:10px;font-family:var(--mono);font-size:11px;color:var(--muted);max-height:100px;overflow-y:auto">
      ${ST.dispatchLog.slice(-6).map(l=>`<div>${l}</div>`).join('')}
      ${calls.slice(0,4).map(c=>`<div>[${new Date(c.logged_at).toLocaleTimeString()}] ${c.action} — ${c.electrician_name} ${c.response?'| Reply: '+c.response:''}</div>`).join('')}
    </div>
    <div id="voice-note-panel"></div>
  </div>`;
}

function elecCard(e,qi,fl){
  const dist=fl?haversine(e.lat,e.lng,fl.lat||11.037,fl.lng||77.043):0;
  const calling=ST.callingId===e.id&&ST.callActive;
  return `<div class="elec-card ${calling?'calling':''}" id="ecard-${e.id}">
    <div>
      <div style="display:flex;align-items:center;gap:8px">
        <div style="width:20px;height:20px;border-radius:50%;background:${qi===0?'var(--danger)':qi===1?'var(--warn)':'var(--muted)'};display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;color:#000">${qi+1}</div>
        <div>
          <div style="font-weight:700;font-size:14px">👷 ${e.name}</div>
          <div style="font-size:11px;color:var(--muted)">${e.zone} · ${e.phone}</div>
        </div>
      </div>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
        <span class="badge ${e.status==='available'?'b-ok':'b-warn'}">${e.status.toUpperCase()}</span>
        ${fl?`<span class="badge b-info">📏 ${rnd(dist,2)} km</span>`:''}
        <span class="badge b-purple">Priority ${qi+1}</span>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
      <button class="btn ${calling?'btn-danger':'btn-green'} btn-sm" onclick="handleCall(${e.id},'${e.name}','${e.phone}')">
        ${calling?'⏹ END CALL':'📞 CALL'}
      </button>
      <button class="btn btn-info btn-sm" onclick="sendMessage(${e.id},'${e.name}','${e.phone}')">💬 MESSAGE</button>
      ${fl?`<button class="btn btn-warn btn-sm" onclick="showDirection(${e.lat},${e.lng},${fl.lat||11.037},${fl.lng||77.043},'${e.name}')">🗺 DIRECTION</button>`:''}
    </div>
  </div>`;
}

window.autoDispatch=async function(){
  const {data:elec}=await API.getElec();
  const {data:faults}=await API.getFaults();
  const fl=faults[0]; if(!fl){alert('No active fault'); return;}
  const sorted=[...elec].sort((a,b)=>haversine(a.lat,a.lng,fl.lat,fl.lng)-haversine(b.lat,b.lng,fl.lat,fl.lng));
  for(let i=0;i<sorted.length;i++){
    const e=sorted[i];
    const logMsg=`[${ts()}] Priority-${i+1}: Auto-calling ${e.name} (${e.phone})…`;
    ST.dispatchLog.push(logMsg);
    if(e.status==='available'){
      ST.callingId=e.id; ST.callActive=true;
      await API.logCall({electrician_id:e.id,fault_id:fl.id,action:'AUTO_DISPATCH',message:`Auto-dispatched to ${fl.line_id}`,response:'En route — ETA 15 min'});
      ST.dispatchLog.push(`[${ts()}] ✔ ${e.name} ACCEPTED — Voice reply: "En route, ETA 15 minutes"`);
      showVoiceNote(e.name,'EN ROUTE','Confirmed — en route to '+fl.line_id+'. ETA 15 minutes.');
      break;
    } else {
      await API.logCall({electrician_id:e.id,fault_id:fl.id,action:'AUTO_CALL_UNANSWERED',message:'Not available',response:'Not available'});
      ST.dispatchLog.push(`[${ts()}] ✗ ${e.name} unavailable — trying next in queue…`);
    }
  }
  f4();
};

window.handleCall=async function(id,name,phone){
  if(ST.callingId===id&&ST.callActive){
    ST.callingId=null; ST.callActive=false;
    await API.logCall({electrician_id:id,action:'CALL_ENDED',message:`Call ended with ${name}`});
    ST.dispatchLog.push(`[${ts()}] Call ended — ${name}`);
  } else {
    ST.callingId=id; ST.callActive=true;
    await API.logCall({electrician_id:id,action:'CALL_INITIATED',message:`Calling ${name} (${phone})`});
    ST.dispatchLog.push(`[${ts()}] 📞 Calling ${name} (${phone})…`);
    setTimeout(async()=>{
      const reply=Math.random()>.3?'Confirmed — on my way':'Currently unavailable';
      await API.logCall({electrician_id:id,action:'CALL_REPLY',response:reply});
      ST.dispatchLog.push(`[${ts()}] 🎙 Voice reply from ${name}: "${reply}"`);
      showVoiceNote(name,Math.random()>.3?'CONFIRMED':'UNAVAILABLE',reply);
    },2000);
  }
  f4();
};

window.sendMessage=async function(id,name,phone){
  const msg=`⚠ FAULT ALERT: Grid fault detected. Please report to duty immediately. Contact control: +91-44-2222-3333`;
  await API.logCall({electrician_id:id,action:'SMS_SENT',message:msg});
  // Also trigger real SMS via backend proxy for this specific electrician
  try{
    await fetch('/api/notify/electricians',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({message:msg,numbers:phone}),
    });
  }catch(e){ console.error('sendMessage SMS error',e); }
  ST.dispatchLog.push(`[${ts()}] 💬 SMS sent to ${name} (${phone})`);
  document.getElementById('dispatch-log').innerHTML+=`<div style="color:var(--accent)">[${ts()}] 💬 Message sent to ${name}: "${msg.substring(0,60)}…"</div>`;
};

window.showDirection=function(eLat,eLng,fLat,fLng,name){
  const url=`https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${eLat},${eLng};${fLat},${fLng}`;
  ST.dispatchLog.push(`[${ts()}] 🗺 Navigation opened for ${name}`);
  window.open(url,'_blank');
};

function showVoiceNote(name,status,text){
  const panel=document.getElementById('voice-note-panel');
  if(!panel) return;
  const col=status==='EN ROUTE'||status==='CONFIRMED'?'var(--green)':'var(--danger)';
  panel.innerHTML=`<div style="margin-top:12px;background:rgba(0,0,0,.4);border:1px solid ${col};border-radius:5px;padding:12px">
    <div style="display:flex;align-items:center;gap:10px">
      <div style="width:36px;height:36px;border-radius:50%;background:${col};display:flex;align-items:center;justify-content:center;font-size:18px">🎙</div>
      <div>
        <div style="font-weight:700;color:${col}">VOICE NOTE — ${name}</div>
        <div style="font-size:11px;color:var(--muted)">${ts()}</div>
      </div>
      <span class="badge ${status==='EN ROUTE'||status==='CONFIRMED'?'b-ok':'b-danger'}" style="margin-left:auto">${status}</span>
    </div>
    <div style="margin-top:10px;background:rgba(255,255,255,.04);border-radius:4px;padding:10px;font-size:13px;color:var(--text)">
      "${text}"
    </div>
    <div style="display:flex;gap:3px;margin-top:8px;align-items:center">
      ${Array.from({length:20},(_,i)=>`<div style="width:3px;height:${6+Math.random()*18}px;background:${col};border-radius:2px;opacity:.8"></div>`).join('')}
      <span style="font-size:10px;color:var(--muted);margin-left:8px">0:03</span>
    </div>
  </div>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F5 — FAULT DETECTION
══════════════════════════════════════════════════════════════════════════════ */
async function f5(){
  const {data}=await API.getLive();
  const faults=data.filter(l=>l.voltage<205||l.load_pct>90);
  const good=data.filter(l=>l.voltage>=210&&l.load_pct<=85);
  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Real-Time Fault Detection</div><div class="ps">Monitors voltage collapse & current interruption — live from database</div></div><span class="fid">F-05</span></div>
    <table class="ftable">
      <thead><tr><th>Line</th><th>Voltage</th><th>Current</th><th>Load</th><th>Status</th><th>Fault Type</th></tr></thead>
      <tbody>${data.map(ln=>{
        const vF=ln.voltage<205,lF=ln.load_pct>90;
        const ft=vF&&lF?'OVERLOAD + UNDERVOLT':vF?'VOLTAGE COLLAPSE':lF?'OVERLOAD':'—';
        const hF=vF||lF;
        return `<tr style="${hF?'background:rgba(239,68,68,.05)':''}">
          <td style="font-weight:700;color:${hF?'var(--danger)':'var(--text)'}">${ln.line_id}</td>
          <td><span style="font-family:var(--mono);color:${vc(ln.voltage)}">${ln.voltage}V</span></td>
          <td><span style="font-family:var(--mono)">${ln.current_a}A</span></td>
          <td><span style="font-family:var(--mono);color:${lc(ln.load_pct)}">${ln.load_pct}%</span></td>
          <td><span class="badge ${hF?'b-danger':'b-ok'}">${hF?'FAULT':'NORMAL'}</span></td>
          <td style="font-size:11px;color:${hF?'var(--danger)':'var(--muted)'}">${ft}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>
    ${faults.length?`<div style="margin-top:12px"><strong style="color:var(--danger)">⚡ FAULT CONDITIONS:</strong>${faults.map(f=>`<div class="alert alert-danger" style="margin-top:6px">
      <span class="blink" style="color:var(--danger)">⚡</span>
      <div><strong style="color:var(--danger)">FAULT — ${f.line_id}</strong><br>
      <span style="font-size:12px">V=${f.voltage}V · I=${f.current_a}A · Load=${f.load_pct}% · Temp=${f.temperature}°C</span></div>
    </div>`).join('')}</div>`:''}
    <div style="margin-top:12px" class="alert alert-ok">✔ NORMAL CONDITION LINES: ${good.map(l=>`${l.line_id} (${l.voltage}V · ${l.load_pct}%)`).join(' | ')||'All lines have some deviation'}</div>
  </div>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F6 — FAULT LOCATION  (pinned map + cause breakdown)
══════════════════════════════════════════════════════════════════════════════ */
async function f6(){
  const {data:faults}=await API.getFaults();
  const {data:live}=await API.getLive();
  const f=faults[0];
  const good=live.filter(l=>l.status==='ok');
  const bad=live.filter(l=>l.status==='critical');

  if(!f){
    document.getElementById('content').innerHTML=`
    <div class="panel"><div class="ph"><div class="pt">Fault Location Identification</div><span class="fid">F-06</span></div>
      <div class="alert alert-ok">✔ No active faults. All grid segments operating normally.</div>
      ${good.map(l=>`<div class="mrow"><span class="ml">${l.line_id}</span><span class="mv" style="color:var(--green)">Normal — ${l.voltage}V · ${l.load_pct}%</span></div>`).join('')}
    </div>`;
    return;
  }

  const causes=buildCauses(live.find(l=>l.line_id===f.line_id)||{temperature:32,rainfall:10,wind_speed:20,line_age:8,load_pct:70,voltage:215});
  const top=causes.reduce((a,b)=>a.pct>b.pct?a:b);

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Fault Location Identification</div><div class="ps">Exact pole/sector pinned on map with cause analysis</div></div><span class="fid">F-06</span></div>
    <div class="g2" style="margin-bottom:13px">
      <div class="stat-card" style="text-align:left;border-color:var(--danger);background:rgba(239,68,68,.05)">
        <div class="stat-label">📍 EXACT FAULT LOCATION</div>
        <div style="font-size:20px;font-weight:700;color:var(--danger)">Pole ${f.pole} — Sector ${f.sector}</div>
        <div style="font-size:12px;color:var(--muted);margin-top:6px">Line: <strong style="color:var(--danger)">${f.line_id}</strong></div>
        <div style="font-size:12px;color:var(--muted);margin-top:3px">Distance from substation: <strong style="color:var(--text)">${f.distance_km} km</strong></div>
        <div style="font-size:12px;color:var(--muted);margin-top:3px">Segment: <strong style="color:var(--warn)">Node ${f.node_from} → Node ${f.node_to}</strong></div>
        <div style="font-size:12px;color:var(--muted);margin-top:3px">Detected: ${new Date(f.detected_at).toLocaleString()}</div>
        <button class="btn btn-green btn-sm" style="margin-top:8px" onclick="resolveF(${f.id})">✔ RESOLVE</button>
      </div>
      <div class="stat-card" style="text-align:left">
        <div class="stat-label">🧠 FAULT CAUSE BREAKDOWN</div>
        ${causes.map(c=>`<div style="margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:3px">
            <span style="color:${c.color}">${c.name}</span>
            <span style="font-family:var(--mono);color:${c.color}">${c.pct}%</span>
          </div>
          <div class="pbar"><div class="pfill" style="width:${c.pct}%;background:${c.color}"></div></div>
        </div>`).join('')}
        <div style="margin-top:8px;font-size:12px;color:var(--text)">Primary: <strong style="color:${top.color}">${top.name} ${top.pct}%</strong></div>
      </div>
    </div>
    <div style="margin-bottom:12px;padding:10px;background:rgba(239,68,68,.06);border:1px solid rgba(239,68,68,.3);border-radius:5px;font-size:12px">
      <strong style="color:var(--danger)">📌 MESSAGE:</strong> <span style="color:var(--text)">Fault detected at <strong>${f.line_id}</strong>, Pole <strong>${f.pole}</strong>, Sector <strong>${f.sector}</strong>. Distance from substation: <strong>${f.distance_km} km</strong>. Primary cause: <strong style="color:${top.color}">${top.name} (${top.pct}%)</strong>.</span>
    </div>
    <div id="fault-map" style="height:280px;border-radius:5px;border:1px solid var(--border);overflow:hidden;margin-bottom:12px"></div>
    <div class="topo topo-bg" style="padding:14px">${faultTopoSVG(f)}</div>
  </div>
  <div class="panel" style="margin-top:0">
    <div class="pt" style="margin-bottom:10px;color:var(--green)">✔ GOOD CONDITION LINES</div>
    <div class="g2">${good.length?good.map(l=>`<div class="stat-card" style="background:rgba(16,185,129,.05);border-color:rgba(16,185,129,.3)">
      <div style="color:var(--green);font-weight:700">${l.line_id}</div>
      <div class="mrow"><span class="ml">Voltage</span><span class="mv" style="color:var(--green)">${l.voltage}V</span></div>
      <div class="mrow" style="border:0"><span class="ml">Risk</span><span class="mv" style="color:var(--green)">${l.risk_pct}%</span></div>
    </div>`).join(''):'<div class="alert alert-warn">All lines have elevated risk</div>'}</div>
  </div>`;

  setTimeout(()=>{
    const mapEl=document.getElementById('fault-map');
    if(!mapEl) return;
    const map=L.map('fault-map',{zoomControl:false,scrollWheelZoom:false}).setView([f.lat||11.037,f.lng||77.043],14);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OSM',maxZoom:18}).addTo(map);
    // RED pin for fault
    const fi=L.divIcon({html:`<div style="width:24px;height:24px;border-radius:50%;background:#ef4444;border:4px solid #fff;box-shadow:0 0 16px #ef4444"></div>`,iconSize:[24,24],iconAnchor:[12,12],className:''});
    L.marker([f.lat||11.037,f.lng||77.043],{icon:fi}).addTo(map)
     .bindPopup(`<b style="color:#ef4444">⚠ FAULT: ${f.line_id}</b><br>Pole ${f.pole} · Sector ${f.sector}<br>${f.distance_km} km from substation<br>Cause: ${f.cause} (${f.cause_confidence}%)`).openPopup();
    // Fault segment in red
    L.polyline([[f.lat-0.005,f.lng-0.004],[f.lat||11.037,f.lng||77.043],[f.lat+0.005,f.lng+0.004]],{color:'#ef4444',weight:6,dashArray:'10,5'}).addTo(map);
    setTimeout(()=>{ try{map.invalidateSize();}catch(e){} },200);
  },100);
}

window.resolveF=async function(id){ await API.resolveFault(id); f6(); };
function faultTopoSVG(f){
  const nodes=['SUB','A','B','C','D'];
  return `<svg width="100%" viewBox="0 0 500 120" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="a1" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M2 1L8 5L2 9" fill="none" stroke="#00c8f0" stroke-width="1.5"/></marker>
    <marker id="a2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M2 1L8 5L2 9" fill="none" stroke="#ef4444" stroke-width="1.5"/></marker></defs>
    ${nodes.map((n,i)=>{
      const isFault=n===f.node_from||n===f.node_to;
      return `<rect x="${i*98+5}" y="38" width="72" height="36" rx="4" fill="${isFault?'rgba(239,68,68,.18)':'rgba(0,200,240,.07)'}" stroke="${isFault?'#ef4444':'#162140'}" stroke-width="${isFault?1.5:1}"/>
      <text x="${i*98+41}" y="60" text-anchor="middle" fill="${isFault?'#ef4444':'#00c8f0'}" font-size="11" font-family="Share Tech Mono,monospace">${n==='SUB'?'SUBST':n}</text>
      ${i<4?`<line x1="${i*98+77}" y1="56" x2="${(i+1)*98+5}" y2="56" stroke="${n===f.node_from?'#ef4444':'#00c8f0'}" stroke-width="${n===f.node_from?2:1.5}" marker-end="url(#${n===f.node_from?'a2':'a1'})" ${n===f.node_from?'stroke-dasharray="6 4"':''}/>`:''}`
    }).join('')}
    <text x="250" y="105" text-anchor="middle" fill="#ef4444" font-size="10" font-family="Share Tech Mono,monospace">▲ FAULT ZONE: Node ${f.node_from} → Node ${f.node_to}</text>
  </svg>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F7 — CAUSE AI
══════════════════════════════════════════════════════════════════════════════ */
async function f7(){
  const {data:faults}=await API.getFaults();
  const {data:live}=await API.getLive();
  const f=faults[0];
  const liveRec=f?live.find(l=>l.line_id===f.line_id):null;
  const causes=liveRec?buildCauses(liveRec):[
    {name:'Storm Damage',pct:25,color:'#a78bfa'},
    {name:'Tree Contact',pct:25,color:'var(--green)'},
    {name:'Equipment Fail',pct:25,color:'var(--warn)'},
    {name:'Overload',pct:25,color:'var(--danger)'},
  ];
  const top=causes.reduce((a,b)=>a.pct>b.pct?a:b);
  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">AI Fault Cause Classification</div><div class="ps">Weighted by temperature, rainfall, wind speed, line age and load data</div></div><span class="fid">F-07</span></div>
    ${f?`<div class="alert alert-danger" style="margin-bottom:12px">Active fault: <strong style="color:var(--danger)">${f.line_id}</strong> — Cause: <strong>${f.cause}</strong> (${f.cause_confidence}% confidence)</div>`:'<div class="alert alert-ok">No active faults — showing balanced distribution</div>'}
    <div class="g2">
      <div>
        <div style="font-size:10px;font-weight:700;letter-spacing:1.5px;color:var(--muted);margin-bottom:12px">PROBABILITY DISTRIBUTION</div>
        ${causes.map(c=>`<div style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;font-size:12px;margin-bottom:4px">
            <span style="color:${c.color};font-weight:600">${c.name}</span>
            <span style="font-family:var(--mono);color:${c.color};font-size:14px;font-weight:700">${c.pct}%</span>
          </div>
          <div class="pbar" style="height:8px"><div class="pfill" style="width:${c.pct}%;background:${c.color}"></div></div>
        </div>`).join('')}
      </div>
      <div>
        <div class="stat-card" style="text-align:left;margin-bottom:10px">
          <div class="stat-label">PRIMARY CAUSE</div>
          <div style="font-size:24px;font-weight:700;color:${top.color}">${top.name}</div>
          <div style="font-size:13px;color:var(--muted);margin-top:4px">Confidence: ${top.pct}%</div>
          <div style="font-size:11px;color:var(--text);margin-top:8px;line-height:1.6">Based on environmental sensors, load history and line age data.</div>
        </div>
        <div class="stat-card" style="text-align:left;background:rgba(16,185,129,.05);border-color:rgba(16,185,129,.3)">
          <div class="stat-label" style="color:var(--green)">✔ GOOD CONDITION</div>
          <div style="font-size:12px;color:var(--text);margin-top:4px">All parameters normal. No imminent cause detected.</div>
          <div style="font-size:11px;color:var(--green);margin-top:4px">Storm:&lt;5% · Tree:&lt;5% · Equipment:&lt;5% · Overload:&lt;5%</div>
        </div>
      </div>
    </div>
  </div>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F8 — AUTO PROTECTION (disconnect if risk>threshold, blue reroute)
══════════════════════════════════════════════════════════════════════════════ */
async function f8(){
  const {data}=await API.getLive();
  const cl=data.find(l=>l.risk_pct>85);
  const goodLines=data.filter(l=>l.risk_pct<=85);
  const trig=!!cl||!!ST.disconnected;
  const dl=ST.disconnected||(cl?cl.line_id:'L-23');
  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Automatic Grid Protection — Shutdown Simulation</div>
    <div class="ps">Auto-disconnects when risk &gt; 85% · Blue = safe lines · Red dashed = disconnected</div></div><span class="fid">F-08</span></div>
    ${trig?`<div class="alert alert-danger"><span class="blink" style="color:var(--danger);font-size:18px">🛡</span>
      <div><strong style="color:var(--danger);font-size:14px">AUTOMATIC PROTECTION TRIGGERED</strong><br>
      Line <strong style="color:var(--danger)">${dl}</strong> — <span style="color:var(--danger);font-weight:700">DISCONNECTED</span><br>
      <span style="font-size:12px;color:var(--muted)">Reason: Risk &gt; ${cl?cl.risk_pct:91}% · Threshold: 85%</span><br>
      <span style="font-size:12px;font-family:var(--mono);color:var(--danger)">Line ${dl} DISCONNECTED — Power flow rerouted</span>
      </div></div>`:`<div class="alert alert-ok">✔ All lines within safe range (risk ≤ 85%). Auto-protection on standby.</div>`}
    <div style="margin-bottom:10px;font-size:12px;color:var(--muted)">Current risk levels: ${data.map(l=>`${l.line_id}: <span style="color:${rc(l.risk_pct)}">${l.risk_pct}%</span>`).join(' · ')}</div>
    <div style="display:flex;gap:8px;margin-bottom:14px;flex-wrap:wrap">
      <button class="btn btn-danger" onclick="forceDisconnect()">⚡ FORCE DISCONNECT</button>
      <button class="btn btn-green" onclick="reconnectAll()">🔁 RECONNECT ALL</button>
    </div>
    <div class="topo topo-bg" style="padding:14px">${protSVG(trig,dl)}</div>
    <div style="margin-top:12px" class="${trig?'alert alert-danger':'alert alert-ok'}">
      ${trig?`⚡ DISCONNECTED LINE: <strong style="color:var(--danger)">${dl}</strong> — Power has been rerouted through alternate path. Safe lines shown in blue above.`:'✔ All lines connected and operating normally. Topology shows full healthy grid.'}
    </div>
  </div>`;
}

window.forceDisconnect=async function(){ ST.disconnected='L-23'; await API.disconnect('L-23'); f8(); };
window.reconnectAll=async function(){ ST.disconnected=null; await API.reconnect(); f8(); };
function protSVG(trig,dl){
  return `<svg width="100%" viewBox="0 0 430 135" xmlns="http://www.w3.org/2000/svg">
    <defs><marker id="a3" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M2 1L8 5L2 9" fill="none" stroke="#3b82f6" stroke-width="1.5"/></marker></defs>
    <rect x="10" y="52" width="55" height="28" rx="4" fill="rgba(59,130,246,.15)" stroke="#3b82f6" stroke-width="1"/>
    <text x="37" y="70" text-anchor="middle" fill="#3b82f6" font-size="10" font-family="Share Tech Mono,monospace">SUB</text>
    <rect x="105" y="22" width="50" height="28" rx="4" fill="rgba(59,130,246,.08)" stroke="#162140" stroke-width="1"/>
    <text x="130" y="40" text-anchor="middle" fill="#c2d4ee" font-size="10" font-family="Share Tech Mono,monospace">N-1</text>
    <rect x="105" y="82" width="50" height="28" rx="4" fill="rgba(59,130,246,.08)" stroke="#162140" stroke-width="1"/>
    <text x="130" y="100" text-anchor="middle" fill="#c2d4ee" font-size="10" font-family="Share Tech Mono,monospace">N-2</text>
    <rect x="210" y="52" width="50" height="28" rx="4" fill="rgba(59,130,246,.08)" stroke="#162140" stroke-width="1"/>
    <text x="235" y="70" text-anchor="middle" fill="#c2d4ee" font-size="10" font-family="Share Tech Mono,monospace">N-3</text>
    <rect x="315" y="52" width="50" height="28" rx="4" fill="rgba(59,130,246,.15)" stroke="#3b82f6" stroke-width="1"/>
    <text x="340" y="70" text-anchor="middle" fill="#3b82f6" font-size="10" font-family="Share Tech Mono,monospace">N-4</text>
    ${trig
      ?`<line x1="65" y1="66" x2="105" y2="36" stroke="#ef4444" stroke-width="2" stroke-dasharray="5 4" opacity=".5"/>
         <text x="78" y="44" fill="#ef4444" font-size="8" font-family="Share Tech Mono,monospace">DISC</text>
         <line x1="155" y1="36" x2="210" y2="66" stroke="#ef4444" stroke-width="2" stroke-dasharray="5 4" opacity=".5"/>`
      :`<line x1="65" y1="66" x2="105" y2="36" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#a3)"/>
        <line x1="155" y1="36" x2="210" y2="66" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#a3)"/>`}
    <line x1="65" y1="66" x2="105" y2="96" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#a3)"/>
    <line x1="155" y1="96" x2="210" y2="66" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#a3)"/>
    <line x1="260" y1="66" x2="315" y2="66" stroke="#3b82f6" stroke-width="1.5" marker-end="url(#a3)"/>
    ${trig?`<text x="215" y="125" text-anchor="middle" fill="#ef4444" font-size="9" font-family="Share Tech Mono,monospace">RED DASHED = DISCONNECTED · BLUE = ACTIVE SAFE LINES</text>`:
    `<text x="215" y="125" text-anchor="middle" fill="#3b82f6" font-size="9" font-family="Share Tech Mono,monospace">BLUE = ALL LINES HEALTHY &amp; CONNECTED</text>`}
  </svg>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F9 — RE-ROUTING  (blue rerouted current)
══════════════════════════════════════════════════════════════════════════════ */
async function f9(){
  const {data}=await API.getLive();
  const hasFault=data.some(l=>l.status==='critical');
  if(hasFault&&ST.reroute==='normal') ST.reroute='fault';
  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Power Re-routing System</div>
    <div class="ps">Rerouted current shown in BLUE · Blocked path in red · Animated flow</div></div><span class="fid">F-09</span></div>
    <div class="tabs">
      <button class="tab ${ST.reroute==='normal'?'active':''}" onclick="ST.reroute='normal';f9()">✔ NORMAL FLOW</button>
      <button class="tab ${ST.reroute==='fault'?'active':''}" onclick="ST.reroute='fault';f9()">⚡ B FAILS → REROUTE</button>
    </div>
    <div class="topo topo-bg" style="padding:14px">${rerouteSVG(ST.reroute)}</div>
    <div style="margin-top:10px">
      ${ST.reroute==='fault'
        ?`<div class="alert alert-warn"><span style="color:var(--warn)">⚡</span><div>
          <strong style="color:var(--warn)">NODE B FAILURE DETECTED</strong><br>
          <span style="font-size:12px">Power rerouted A → D → C. <strong style="color:#3b82f6">Blue animated lines = rerouted current direction.</strong> Blocked path shown in red.</span>
          </div></div>`
        :`<div class="alert alert-ok">✔ Normal flow active: Substation → A → B → C. All paths healthy.</div>`}
    </div>
  </div>`;
}

function rerouteSVG(mode){
  const f=mode==='fault';
  return `<svg width="100%" viewBox="0 0 500 175" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <marker id="aN" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M2 1L8 5L2 9" fill="none" stroke="#3b82f6" stroke-width="1.5"/></marker>
      <marker id="aB" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M2 1L8 5L2 9" fill="none" stroke="#3b82f6" stroke-width="1.5"/></marker>
    </defs>
    <rect x="10" y="65" width="60" height="32" rx="4" fill="rgba(59,130,246,.15)" stroke="#3b82f6" stroke-width="1"/>
    <text x="40" y="85" text-anchor="middle" fill="#3b82f6" font-size="11" font-family="Share Tech Mono,monospace">SUB</text>
    <rect x="120" y="65" width="52" height="32" rx="4" fill="${f?'rgba(59,130,246,.15)':'rgba(59,130,246,.08)'}" stroke="${f?'#3b82f6':'#162140'}" stroke-width="1"/>
    <text x="146" y="85" text-anchor="middle" fill="${f?'#3b82f6':'#c2d4ee'}" font-size="11" font-family="Share Tech Mono,monospace">A</text>
    <rect x="240" y="65" width="52" height="32" rx="4" fill="${f?'rgba(239,68,68,.15)':'rgba(59,130,246,.08)'}" stroke="${f?'#ef4444':'#162140'}" stroke-width="${f?2:1}"/>
    <text x="266" y="85" text-anchor="middle" fill="${f?'#ef4444':'#c2d4ee'}" font-size="11" font-family="Share Tech Mono,monospace">${f?'B-FAIL':'B'}</text>
    <rect x="240" y="128" width="52" height="32" rx="4" fill="${f?'rgba(59,130,246,.2)':'rgba(22,33,64,.5)'}" stroke="${f?'#3b82f6':'#162140'}" stroke-width="${f?1.5:.5}"/>
    <text x="266" y="148" text-anchor="middle" fill="${f?'#3b82f6':'#4a6080'}" font-size="11" font-family="Share Tech Mono,monospace">D</text>
    <rect x="370" y="65" width="52" height="32" rx="4" fill="rgba(59,130,246,.15)" stroke="#3b82f6" stroke-width="1"/>
    <text x="396" y="85" text-anchor="middle" fill="#3b82f6" font-size="11" font-family="Share Tech Mono,monospace">C</text>
    <line x1="70" y1="81" x2="120" y2="81" stroke="#3b82f6" stroke-width="${f?4:2}" ${f?'stroke-dasharray="8 4"':''} marker-end="url(#aN)" class="${f?'flow-anim':''}"/>
    ${f?`<line x1="172" y1="81" x2="240" y2="81" stroke="#ef4444" stroke-width="1.5" stroke-dasharray="5 5" opacity=".4"/>
        <text x="206" y="75" text-anchor="middle" fill="#ef4444" font-size="9" font-family="Share Tech Mono,monospace">BLOCKED</text>
        <path d="M146 97 Q146 144 240 144" fill="none" stroke="#3b82f6" stroke-width="3.5" stroke-dasharray="8 4" marker-end="url(#aB)" class="flow-anim"/>
        <text x="166" y="128" fill="#3b82f6" font-size="9" font-family="Share Tech Mono,monospace">REROUTE</text>
        <path d="M292 144 Q396 144 396 97" fill="none" stroke="#3b82f6" stroke-width="3.5" stroke-dasharray="8 4" marker-end="url(#aB)" class="flow-anim"/>
        <text x="375" y="162" text-anchor="middle" fill="#3b82f6" font-size="9" font-family="Share Tech Mono,monospace">ACTIVE</text>`
      :`<line x1="172" y1="81" x2="240" y2="81" stroke="#3b82f6" stroke-width="2" marker-end="url(#aN)"/>
        <line x1="292" y1="81" x2="370" y2="81" stroke="#3b82f6" stroke-width="2" marker-end="url(#aN)"/>
        <path d="M146 97 Q146 144 240 144" fill="none" stroke="#162140" stroke-width="1" opacity=".5"/>
        <path d="M292 144 Q396 144 396 97" fill="none" stroke="#162140" stroke-width="1" opacity=".5"/>`}
    <style>.flow-anim{stroke-dasharray:8 4;animation:flow 1.2s linear infinite}@keyframes flow{to{stroke-dashoffset:-24}}</style>
  </svg>`;
}

/* ══════════════════════════════════════════════════════════════════════════════
   F10 — EV CONTROL  (auto reduce + "no current load" message)
══════════════════════════════════════════════════════════════════════════════ */
async function f10(){
  const {data,evReduced}=await API.getLive();
  ST.evReduced=evReduced;
  const avgLoad=Math.round(data.reduce((s,r)=>s+r.load_pct,0)/data.length);
  const ov=avgLoad>90;
  // Auto-reduce if overloaded
  if(ov&&!evReduced){ await API.reduceEV(); }

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">EV Charging Load Control</div>
    <div class="ps">Auto-reduces 30% on overload · Status displayed · Zero load message on reduction</div></div><span class="fid">F-10</span></div>
    ${ov&&!evReduced?`<div class="alert alert-danger">
      <span class="blink" style="color:var(--danger);font-size:16px">🔔</span>
      <div><strong style="color:var(--danger)">GRID OVERLOAD DETECTED — ${avgLoad}%</strong><br>
      <span style="font-size:12px">Automatically reducing EV charging by 30%…</span>
      <div style="display:flex;gap:2px;margin-top:4px">${Array.from({length:10},(_,i)=>`<div style="width:3px;height:${7+Math.random()*14}px;background:var(--danger);border-radius:2px;animation:wave .6s ease-in-out infinite;animation-delay:${i*.1}s"></div>`).join('')}</div>
      </div></div>`:''}
    ${evReduced?`<div class="alert alert-warn">
      <span style="font-size:20px">⚡</span>
      <div>
        <strong style="color:var(--warn);font-size:14px">EV CHARGING LOAD REDUCED — 30% CUT APPLIED</strong><br>
        <strong style="color:var(--warn);font-size:16px;display:block;margin-top:4px">⚠ THERE IS NO CURRENT LOAD ON EV STATIONS</strong>
        <span style="font-size:12px;color:var(--muted)">Reduction: 30% · Reason: Grid Overload Prevention · EV stations operating at 70% capacity</span>
      </div>
    </div>`:'<div class="alert alert-ok">✔ EV charging at full capacity. Grid load normal.</div>'}
    <div class="g3" style="margin-bottom:14px">
      <div class="stat-card"><div class="stat-label">GRID LOAD</div><div class="stat-val" style="color:${avgLoad>90?'var(--danger)':avgLoad>75?'var(--warn)':'var(--green)'}">${avgLoad}%</div>
        <div style="font-size:10px;color:var(--muted);margin-top:4px">${avgLoad>90?'⚠ OVERLOAD':'✔ Normal'}</div></div>
      <div class="stat-card"><div class="stat-label">EV STATIONS</div><div class="stat-val" style="color:var(--accent)">24</div>
        <div style="font-size:10px;color:var(--muted);margin-top:4px">${evReduced?'⚠ Load reduced':'✔ Full power'}</div></div>
      <div class="stat-card"><div class="stat-label">EV POWER</div><div class="stat-val" style="color:${evReduced?'var(--warn)':'var(--green)'}">${evReduced?'70':'100'}%</div>
        <div style="font-size:10px;color:${evReduced?'var(--warn)':'var(--green)'};margin-top:4px">${evReduced?'Reduced 30%':'Normal'}</div></div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-warn" onclick="doReduceEV()">⬇ REDUCE EV 30%</button>
      <button class="btn btn-green" onclick="doRestoreEV()">⬆ RESTORE NORMAL</button>
    </div>
  </div>`;
}
window.doReduceEV=async function(){ await API.reduceEV(); f10(); };
window.doRestoreEV=async function(){ stopAlarm(); await API.restoreEV(); f10(); };

/* ══════════════════════════════════════════════════════════════════════════════
   F11 — GRID HEALTH
══════════════════════════════════════════════════════════════════════════════ */
async function f11(){
  const {data}=await API.getHealth();
  const {voltageStability:vs=0,loadBalance:lb=0,faultRisk:fr=0,score=0,history=[]}=data;
  const col=score>80?'var(--green)':score>60?'var(--warn)':'var(--danger)';
  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Grid Stability Score — Health Report</div>
    <div class="ps">Composite score: voltage + load + risk + fault probability</div></div><span class="fid">F-11</span></div>
    <div style="display:flex;align-items:center;gap:20px;margin-bottom:14px;flex-wrap:wrap">
      <div class="ring-wrap">
        <svg width="100" height="100" viewBox="0 0 100 100">
          <circle cx="50" cy="50" r="44" fill="none" stroke="rgba(255,255,255,.05)" stroke-width="8"/>
          <circle cx="50" cy="50" r="44" fill="none" stroke="${col}" stroke-width="8" stroke-dasharray="${score*2.76} 276" stroke-linecap="round"/>
        </svg>
        <div class="ring-num" style="color:${col}">${score}</div>
      </div>
      <div style="flex:1">
        <div style="font-size:22px;font-weight:700;color:${col};margin-bottom:4px">${score>80?'HEALTHY':score>60?'MODERATE RISK':'CRITICAL STATE'}</div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px">Composite grid stability index</div>
        <canvas id="hChart" height="52"></canvas>
      </div>
    </div>
    <div class="g2">
      ${[{l:'Voltage Stability',v:vs,c:'var(--accent)'},{l:'Load Balance',v:lb,c:'#a78bfa'},{l:'Fault Risk',v:fr,c:'var(--danger)',inv:true},{l:'Grid Score',v:score,c:col}].map(m=>`
      <div class="stat-card" style="text-align:left">
        <div class="stat-label">${m.l}</div>
        <div class="stat-val" style="color:${m.c}">${m.v}%</div>
        <div class="pbar" style="margin-top:6px"><div class="pfill" style="width:${m.inv?100-m.v:m.v}%;background:${m.c}"></div></div>
        <div style="font-size:10px;color:var(--muted);margin-top:4px">${m.inv?(m.v>50?'⚠ High risk':'✔ Low risk'):(m.v>70?'✔ Good':'⚠ Low')}</div>
      </div>`).join('')}
    </div>
  </div>`;
  const ctx=document.getElementById('hChart');
  if(ctx&&history.length){
    ST.charts.health=new Chart(ctx,{type:'line',data:{labels:history.map(()=>''),
      datasets:[{data:history.map(h=>Math.round(100-h.avg_risk)),borderColor:'#3b82f6',borderWidth:1.5,pointRadius:0,tension:.4,fill:true,backgroundColor:'rgba(59,130,246,.07)'}]},
      options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false},tooltip:{enabled:false}},scales:{x:{display:false},y:{display:false,min:0,max:100}}}});
  }
}

/* ══════════════════════════════════════════════════════════════════════════════
   F12 — OUTAGE IMPACT  (auto display + living standard analysis)
══════════════════════════════════════════════════════════════════════════════ */
async function f12(){
  const {data}=await API.getOutage();
  const {homes=0,commercial=0,ev=0,fault}=data;
  const hasFault=!!fault;
  // Auto-apply visual fault if button was pressed
  const items=[
    {l:'Homes Affected',     v:homes,      i:'🏠',c:'var(--warn)',  living:'Residential power outage affects lighting, cooking, medical equipment, refrigeration'},
    {l:'Commercial Buildings',v:commercial, i:'🏢',c:'var(--accent)',living:'Business operations halted — losses estimated at ₹2.4L/hr per building'},
    {l:'EV Charging Stations',v:ev,         i:'⚡',c:'#a78bfa',     living:'EV charging unavailable — affects daily commute of approximately '+(ev*15)+' vehicle owners'},
  ];

  document.getElementById('content').innerHTML=`
  <div class="panel">
    <div class="ph"><div><div class="pt">Outage Impact Prediction</div>
    <div class="ps">Living standard impact analysis — auto-displays on fault detection</div></div>
    <div style="display:flex;gap:8px;align-items:center">
      <span class="fid">F-12</span>
      <select id="impact-line" class="sg-select" style="font-size:10px;padding:3px 8px">
        ${ST.liveData.map(l=>`<option value="${l.line_id}">${l.line_id}</option>`).join('')||'<option>LB-105</option>'}
      </select>
      <button class="btn btn-danger btn-sm" onclick="triggerOutageFault()">⚡ APPLY FAULT</button>
      <button class="btn btn-green btn-sm" onclick="clearOutageFault()">✔ CLEAR</button>
    </div>
    </div>
    ${hasFault?`<div class="alert alert-danger"><span class="blink" style="color:var(--danger)">⚠</span>
      <strong style="color:var(--danger)">ACTIVE FAULT: ${fault.line_id}</strong> — Impact prediction active. Values updated automatically.</div>`
      :`<div class="alert alert-ok">✔ No active faults. All counters at zero. Press APPLY FAULT to simulate outage impact.</div>`}
    <div class="g3" style="margin-bottom:14px">
      ${items.map(m=>`<div class="stat-card" style="border-color:${hasFault?m.c:'var(--border)'};transition:all .5s">
        <div style="font-size:22px;margin-bottom:6px">${m.i}</div>
        <div class="onum ${m.v===0?'zero':''}" style="transition:all .5s">${m.v}</div>
        <div style="font-size:11px;color:var(--muted);margin-top:5px">${m.l}</div>
        ${hasFault&&m.v>0?`<div style="font-size:10px;color:${m.c};margin-top:6px;line-height:1.4">${m.living}</div>`:''}
      </div>`).join('')}
    </div>
    ${hasFault?`
    <div style="background:rgba(239,68,68,.05);border:1px solid rgba(239,68,68,.3);border-radius:5px;padding:14px">
      <div style="font-weight:700;color:var(--danger);margin-bottom:10px">📊 LIVING STANDARD IMPACT ANALYSIS</div>
      <div class="mrow"><span class="ml">Total people affected</span><span class="mv" style="color:var(--danger)">${homes*3+commercial*20+ev*8} persons est.</span></div>
      <div class="mrow"><span class="ml">Economic impact</span><span class="mv" style="color:var(--danger)">₹${((commercial*2.4+homes*.08+ev*.5)*1000).toFixed(0)}/hr</span></div>
      <div class="mrow"><span class="ml">Medical risk</span><span class="mv" style="color:var(--warn)">Medium — ${Math.round(homes*.02)} homes on medical equipment</span></div>
      <div class="mrow"><span class="ml">EV commuters impacted</span><span class="mv" style="color:#a78bfa)">${ev*15} vehicles</span></div>
      <div class="mrow" style="border:0"><span class="ml">Est. restoration time</span><span class="mv" style="color:var(--text)">${Math.floor(Math.random()*3)+1}–${Math.floor(Math.random()*3)+4} hours</span></div>
    </div>`:''}
    <div style="margin-top:12px" class="alert alert-ok">✔ NORMAL CONDITION: When no fault exists — homes: 0, commercial: 0, EV: 0. Living standard unaffected.</div>
  </div>`;
}

window.triggerOutageFault=async function(){
  const id=document.getElementById('impact-line')?document.getElementById('impact-line').value:'LB-105';
  await API.applyFault(id);
  setTimeout(f12,800);
};
window.clearOutageFault=async function(){ await API.clearFault(); stopAlarm(); setTimeout(f12,800); };
window.goMap=function(l){ ST.targetLine=l; go(3); };

/* ── CLOCK + AUTO POLL ────────────────────────────────────────────────────────── */
setInterval(()=>{ const c=document.getElementById('clock'); if(c)c.textContent=new Date().toLocaleTimeString(); },1000);
setInterval(async()=>{
  const l=document.getElementById('refresh-lbl');
  if(l)l.innerHTML='DATA: <strong style="color:var(--warn)">UPDATING</strong>';
  await renderFeature();
  if(l)l.innerHTML='DATA: <strong>LIVE</strong>';
},30000);
renderFeature();
