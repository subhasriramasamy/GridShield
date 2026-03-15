// backend/gridSimulator.js
const { db } = require('../database/db');

// LB-105 base values are now NORMAL (healthy) — faults only via Apply Fault button
const BASE_V   = {'LB-101':220,'LB-102':218,'LB-103':215,'LB-104':222,'LB-105':219,'LB-106':221};
const BASE_L   = {'LB-101':55, 'LB-102':62, 'LB-103':78, 'LB-104':45, 'LB-105':58, 'LB-106':68};
const BASE_AGE = {'LB-101':3,  'LB-102':7,  'LB-103':12, 'LB-104':2,  'LB-105':18, 'LB-106':5};

let tick = 0;
let evReduced = false;
let manualFault = null; // set when "Apply Fault" button pressed

const stmtInsertReading = db.prepare(
  `INSERT INTO grid_readings (line_id,voltage,current_a,load_pct,risk_pct,status,temperature,rainfall,wind_speed,line_age,recorded_at)
   VALUES (@line_id,@voltage,@current_a,@load_pct,@risk_pct,@status,@temperature,@rainfall,@wind_speed,@line_age,@recorded_at)`);
const stmtInsertFault = db.prepare(
  `INSERT INTO faults (line_id,fault_type,cause,cause_confidence,pole,sector,distance_km,node_from,node_to,status,homes_affected,comm_affected,ev_affected)
   VALUES (@line_id,@fault_type,@cause,@cause_confidence,@pole,@sector,@distance_km,@node_from,@node_to,'active',@homes_affected,@comm_affected,@ev_affected)`);
const stmtInsertEvent = db.prepare(
  `INSERT INTO grid_events (event_type,line_id,description,severity) VALUES (@event_type,@line_id,@description,@severity)`);
const stmtExistingFault = db.prepare(`SELECT id FROM faults WHERE line_id=? AND status='active'`);
const stmtResolveFault  = db.prepare(
  `UPDATE faults SET status='resolved', resolved_at=datetime('now') WHERE line_id=? AND status='active' AND detected_at < datetime('now','-5 minutes')`);
const stmtResolveManual = db.prepare(
  `UPDATE faults SET status='resolved', resolved_at=datetime('now') WHERE line_id=? AND status='active'`);
const stmtTrimReadings  = db.prepare(
  `DELETE FROM grid_readings WHERE id NOT IN (SELECT id FROM grid_readings ORDER BY recorded_at DESC LIMIT 1200)`);

// ── Random Forest–style risk prediction (ensemble of decision trees) ────────
function clamp(v,min,max){ return v<min?min:v>max?max:v; }

function rfTree1(f){
  let r = 20;
  if(f.voltage < 210) r += 25;
  if(f.load_pct > 80) r += 25;
  if(f.temperature > 36) r += 10;
  if(f.rainfall > 12) r += 10;
  if(f.wind_speed > 32) r += 5;
  if(f.line_age > 12) r += 5;
  return clamp(r,0,100);
}

function rfTree2(f){
  let r = 15;
  if(f.load_pct > 70) r += (f.load_pct - 70) * 0.9;
  if(f.voltage < 215) r += (215 - f.voltage) * 0.8;
  if(f.temperature > 40) r += 12;
  if(f.rainfall > 18) r += 8;
  if(f.line_age > 15) r += 10;
  return clamp(r,0,100);
}

function rfTree3(f){
  let r = 10;
  if(f.wind_speed > 40) r += 20;
  if(f.rainfall > 15) r += 20;
  if(f.load_pct > 85) r += 15;
  if(f.voltage < 205) r += 15;
  return clamp(r,0,100);
}

function rfTree4(f){
  let r = 25;
  if(f.line_age > 10) r += (f.line_age - 10) * 1.5;
  if(f.temperature > 35 && f.load_pct > 75) r += 15;
  if(f.voltage < 218 && f.wind_speed > 30) r += 10;
  return clamp(r,0,100);
}

function rfTree5(f){
  let r = 18;
  if(f.load_pct > 75) r += 18;
  if(f.voltage < 212) r += 12;
  if(f.temperature > 38) r += 10;
  if(f.rainfall > 10 && f.wind_speed > 35) r += 10;
  return clamp(r,0,100);
}

function predictRiskRandomForest(f){
  const trees = [rfTree1, rfTree2, rfTree3, rfTree4, rfTree5];
  const sum = trees.reduce((acc,t)=>acc+t(f),0);
  // small jitter so dashboard feels live
  const jitter = (Math.random() - 0.5) * 4;
  return clamp(sum / trees.length + jitter, 0, 100);
}

function simulate() {
  tick++;
  const lines = db.prepare('SELECT * FROM power_lines').all();
  if (!lines.length) return [];

  const evLoad = evReduced ? 58 : 85 + Math.sin(tick * 0.1) * 4;
  // Simulate weather cycling
  const baseTemp     = 32 + Math.sin(tick * 0.05) * 8;
  const baseRain     = Math.max(0, Math.sin(tick * 0.07) * 25);
  const baseWind     = 15 + Math.sin(tick * 0.09) * 20;

  const readings = lines.map((ln, i) => {
    const base  = BASE_V[ln.line_id] || 220;
    const lBase = BASE_L[ln.line_id] || 65;
    const age   = BASE_AGE[ln.line_id] || 5;
    const spike = (tick % 9 === i % 9) ? Math.random() * 26 : 0;

    // Environmental factors affect risk
    const forceRisk = manualFault === ln.line_id;
    const temperature  = +(baseTemp  + (Math.random() - .5) * 4).toFixed(1);
    const rainfall     = +(baseRain  + Math.random() * 5).toFixed(1);
    const wind_speed   = +(baseWind  + (Math.random() - .5) * 8).toFixed(1);
    const envBoost     = (temperature > 38 ? 8 : 0) + (rainfall > 15 ? 10 : 0) + (wind_speed > 45 ? 12 : 0) + (age > 15 ? 15 : age > 10 ? 8 : 0);

    const voltage   = forceRisk ? +(base - 40 + (Math.random()-0.5)*5).toFixed(1) :
                      +((base + (Math.random() - .5) * 14).toFixed(1));
    const current_a = +((80 + Math.random() * 40 + spike).toFixed(1));
    const load_pct  = forceRisk ? Math.min(100, +(lBase + 25 + Math.random()*10).toFixed(1)) :
                      Math.min(100, +((lBase + Math.random() * 16 + spike * .5 + (evLoad - 85) * .3).toFixed(1)));
    const baseFeatures = { voltage, load_pct, temperature, rainfall, wind_speed, line_age: age };
    const risk_pct  = forceRisk
      ? Math.min(100, +(88 + Math.random()*10).toFixed(1))
      : +predictRiskRandomForest(baseFeatures).toFixed(1);
    const status    = risk_pct > 85 ? 'critical' : risk_pct > 60 ? 'warn' : 'ok';

    return { line_id:ln.line_id, voltage, current_a, load_pct, risk_pct, status,
             temperature, rainfall, wind_speed, line_age:age,
             recorded_at:new Date().toISOString(), pole:ln.pole, sector:ln.sector };
  });

  try {
    db.begin();
    readings.forEach(r => stmtInsertReading.run(r));

    readings.filter(r => r.status === 'critical').forEach(r => {
      if (stmtExistingFault.get(r.line_id)) return;
      const causes = ['Storm Damage','Tree Contact','Equipment Failure','Overload'];
      const rands  = causes.map(() => Math.random());
      // Weight cause by conditions
      if (r.rainfall > 15)    rands[0] *= 3;
      if (r.wind_speed > 40)  rands[0] *= 2;
      if (r.line_age > 12)    rands[2] *= 2.5;
      if (r.load_pct > 85)    rands[3] *= 3;
      const sum  = rands.reduce((a, b) => a + b, 0);
      const pcts = rands.map(v => Math.round(v / sum * 100));
      const ti   = pcts.indexOf(Math.max(...pcts));
      const nodes = ['A','B','C','D'];
      const ni    = Math.floor(Math.random() * 3);
      stmtInsertFault.run({
        line_id:r.line_id, fault_type:r.voltage<205?'VOLTAGE_COLLAPSE':'OVERLOAD',
        cause:causes[ti], cause_confidence:pcts[ti], pole:r.pole, sector:r.sector,
        distance_km:+((1.2+Math.random()*4).toFixed(2)),
        node_from:nodes[ni], node_to:nodes[ni+1]||nodes[ni-1],
        homes_affected:Math.floor(Math.random()*300)+100,
        comm_affected:Math.floor(Math.random()*12)+3,
        ev_affected:Math.floor(Math.random()*6)+1,
      });
      stmtInsertEvent.run({event_type:'FAULT_DETECTED',line_id:r.line_id,
        description:`Critical fault on ${r.line_id} — risk ${r.risk_pct}%`,severity:'critical'});
    });

    readings.filter(r => r.status !== 'critical').forEach(r => stmtResolveFault.run(r.line_id));
    stmtTrimReadings.run();

    const avgLoad = readings.reduce((s,r)=>s+r.load_pct,0)/readings.length;
    if (avgLoad>90 && !evReduced) {
      evReduced=true;
      stmtInsertEvent.run({event_type:'EV_REDUCTION',line_id:null,description:'Auto EV reduction — grid overload',severity:'warn'});
    } else if (avgLoad<80 && evReduced && !manualFault) {
      evReduced=false;
    }

    db.commit();
  } catch(e) {
    db.rollback();
    console.error('Simulator error:', e.message);
  }
  return readings;
}

module.exports = {
  simulate,
  getEvReduced: ()    => evReduced,
  setEvReduced: v     => { evReduced = v; },
  applyFault:   lineId => { manualFault = lineId; },
  clearFault:   ()    => {
    if (manualFault) {
      try { stmtResolveManual.run(manualFault); } catch (_) {}
    }
    manualFault = null;
  },
  getManualFault: ()  => manualFault,
};
