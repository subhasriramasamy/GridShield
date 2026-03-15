// database/seed.js
const { initDb } = require('./db');

async function seed() {
  const db = await initDb();

  const tables = [
    `CREATE TABLE IF NOT EXISTS power_lines (
       id INTEGER PRIMARY KEY AUTOINCREMENT, line_id TEXT NOT NULL UNIQUE,
       pole INTEGER NOT NULL, sector INTEGER NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
       zone TEXT NOT NULL DEFAULT 'Zone A', capacity_kw REAL NOT NULL DEFAULT 500.0,
       created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS grid_readings (
       id INTEGER PRIMARY KEY AUTOINCREMENT, line_id TEXT NOT NULL,
       voltage REAL NOT NULL, current_a REAL NOT NULL, load_pct REAL NOT NULL,
       risk_pct REAL NOT NULL, status TEXT NOT NULL,
       temperature REAL DEFAULT 30, rainfall REAL DEFAULT 0,
       wind_speed REAL DEFAULT 10, line_age INTEGER DEFAULT 5,
       recorded_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS electricians (
       id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, zone TEXT NOT NULL,
       phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'available',
       lat REAL NOT NULL, lng REAL NOT NULL,
       created_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS faults (
       id INTEGER PRIMARY KEY AUTOINCREMENT, line_id TEXT NOT NULL,
       fault_type TEXT NOT NULL, cause TEXT, cause_confidence REAL,
       pole INTEGER, sector INTEGER, distance_km REAL, node_from TEXT, node_to TEXT,
       status TEXT NOT NULL DEFAULT 'active',
       homes_affected INTEGER DEFAULT 0, comm_affected INTEGER DEFAULT 0, ev_affected INTEGER DEFAULT 0,
       detected_at TEXT NOT NULL DEFAULT (datetime('now')), resolved_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS recommendations (
       id INTEGER PRIMARY KEY AUTOINCREMENT, line_id TEXT NOT NULL,
       action_type TEXT NOT NULL, description TEXT NOT NULL,
       priority TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'pending',
       assigned_to INTEGER, created_at TEXT NOT NULL DEFAULT (datetime('now')), completed_at TEXT)`,
    `CREATE TABLE IF NOT EXISTS call_logs (
       id INTEGER PRIMARY KEY AUTOINCREMENT, electrician_id INTEGER NOT NULL,
       fault_id INTEGER, action TEXT NOT NULL, message TEXT, response TEXT,
       logged_at TEXT NOT NULL DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS grid_events (
       id INTEGER PRIMARY KEY AUTOINCREMENT, event_type TEXT NOT NULL, line_id TEXT,
       description TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info',
       created_at TEXT NOT NULL DEFAULT (datetime('now')))`
  ];
  tables.forEach(sql => db.exec(sql));

  ['grid_readings','call_logs','recommendations','faults','electricians','power_lines','grid_events']
    .forEach(t => db.exec(`DELETE FROM ${t}`));

  const insertLine = db.prepare(
    `INSERT INTO power_lines (line_id,pole,sector,lat,lng,zone,capacity_kw)
     VALUES (@line_id,@pole,@sector,@lat,@lng,@zone,@capacity_kw)`);
  [
    {line_id:'LB-101',pole:14,sector:2,lat:11.0250,lng:77.0110,zone:'Zone A',capacity_kw:500},
    {line_id:'LB-102',pole:21,sector:3,lat:11.0310,lng:77.0250,zone:'Zone A',capacity_kw:500},
    {line_id:'LB-103',pole:9, sector:1,lat:11.0180,lng:77.0380,zone:'Zone B',capacity_kw:450},
    {line_id:'LB-104',pole:33,sector:5,lat:11.0440,lng:77.0190,zone:'Zone B',capacity_kw:600},
    {line_id:'LB-105',pole:23,sector:4,lat:11.0370,lng:77.0430,zone:'Zone C',capacity_kw:550},
    {line_id:'LB-106',pole:17,sector:6,lat:11.0220,lng:77.0550,zone:'Zone C',capacity_kw:480},
  ].forEach(l => insertLine.run(l));

  const insertElec = db.prepare(
    `INSERT INTO electricians (name,zone,phone,status,lat,lng)
     VALUES (@name,@zone,@phone,@status,@lat,@lng)`);
  [
    {name:'Jaisree', zone:'Zone A',phone:'9500343839',status:'available',lat:11.0280,lng:77.0150},
    {name:'Pranav',  zone:'Zone B',phone:'9894861479',status:'on-duty',  lat:11.0400,lng:77.0300},
    {name:'subhasri', zone:'Zone C',phone:'9342017020',status:'available',lat:11.0330,lng:77.0500},
  ].forEach(e => insertElec.run(e));

  const insertR = db.prepare(
    `INSERT INTO grid_readings (line_id,voltage,current_a,load_pct,risk_pct,status,temperature,rainfall,wind_speed,line_age,recorded_at)
     VALUES (@line_id,@voltage,@current_a,@load_pct,@risk_pct,@status,@temperature,@rainfall,@wind_speed,@line_age,@recorded_at)`);
  const bV={'LB-101':220,'LB-102':218,'LB-103':215,'LB-104':222,'LB-105':219,'LB-106':221};
  const bL={'LB-101':55,'LB-102':62,'LB-103':78,'LB-104':45,'LB-105':58,'LB-106':68};
  const bAge={'LB-101':3,'LB-102':7,'LB-103':12,'LB-104':2,'LB-105':18,'LB-106':5};

  ['LB-101','LB-102','LB-103','LB-104','LB-105','LB-106'].forEach(lid => {
    for (let i=10;i>=0;i--) {
      const v  = +(bV[lid]+(Math.random()-.5)*14).toFixed(1);
      const c  = +(80+Math.random()*40).toFixed(1);
      const lp = Math.min(100,+(bL[lid]+Math.random()*15).toFixed(1));
      const rp = Math.min(100,+((250-v)*1.2+(lp-50)*.8+Math.random()*6).toFixed(1));
      insertR.run({
        line_id:lid, voltage:v, current_a:c, load_pct:lp, risk_pct:rp,
        status:rp>85?'critical':rp>60?'warn':'ok',
        temperature:+(28+Math.random()*15).toFixed(1),
        rainfall:+(Math.random()*20).toFixed(1),
        wind_speed:+(5+Math.random()*40).toFixed(1),
        line_age: bAge[lid],
        recorded_at:new Date(Date.now()-i*5*60000).toISOString()
      });
    }
  });

  // No pre-seeded faults: LB-105 starts healthy. Use 'Apply Fault' button to simulate.
  const ev = db.prepare(`INSERT INTO grid_events (event_type,line_id,description,severity) VALUES (@t,@l,@d,@s)`);
  ev.run({t:'SYSTEM_STARTUP',l:null,d:'SmartGrid AI system initialised — all lines normal',s:'info'});

  console.log('✅  Database seeded → database/smartgrid.db');
}
seed().catch(err => { console.error('❌ Seed failed:', err); process.exit(1); });
