// backend/routes/api.js
const express   = require('express');
const router    = express.Router();
const { db }    = require('../../database/db');
const simulator = require('../gridSimulator');

const FAST2SMS_API_KEY = process.env.FAST2SMS_API_KEY || '1DdGaTzzayJk547mOttQaJQhh1lbBAh9OyQCah5UTvukgsCIbCCHlXjtprku';

// ── LIVE READINGS ─────────────────────────────────────────────────────────────
router.get('/grid/live', (req, res) => {
  try {
    const readings = db.prepare(`
      SELECT r.*, p.lat, p.lng, p.pole, p.sector, p.zone, p.capacity_kw
      FROM grid_readings r
      JOIN power_lines p ON r.line_id = p.line_id
      WHERE r.id IN (SELECT MAX(id) FROM grid_readings GROUP BY line_id)
      ORDER BY r.line_id`).all();
    res.json({ ok:true, data:readings, evReduced:simulator.getEvReduced(), manualFault:simulator.getManualFault() });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.get('/grid/history/:lineId', (req, res) => {
  try {
    const rows = db.prepare(`SELECT voltage,current_a,load_pct,risk_pct,status,temperature,rainfall,wind_speed,line_age,recorded_at
      FROM grid_readings WHERE line_id=? ORDER BY recorded_at DESC LIMIT 50`).all(req.params.lineId);
    res.json({ ok:true, data:rows.reverse() });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.get('/grid/health', (req, res) => {
  try {
    const readings = db.prepare(`SELECT * FROM grid_readings WHERE id IN (SELECT MAX(id) FROM grid_readings GROUP BY line_id)`).all();
    if (!readings.length) return res.json({ ok:true, data:{score:0,voltageStability:0,loadBalance:0,faultRisk:0,history:[]} });
    const avgV = readings.reduce((s,r)=>s+r.voltage,0)/readings.length;
    const avgL = readings.reduce((s,r)=>s+r.load_pct,0)/readings.length;
    const avgR = readings.reduce((s,r)=>s+r.risk_pct,0)/readings.length;
    const voltageStability = Math.round(Math.min(100,Math.max(0,100-Math.abs(220-avgV)*2)));
    const loadBalance      = Math.round(Math.min(100,Math.max(0,100-avgL)));
    const faultRisk        = Math.round(avgR);
    const score            = Math.round(voltageStability*.35+loadBalance*.3+(100-faultRisk)*.35);
    const history = db.prepare(`SELECT AVG(risk_pct) AS avg_risk,recorded_at FROM grid_readings
      GROUP BY strftime('%Y-%m-%dT%H:%M',recorded_at) ORDER BY recorded_at DESC LIMIT 14`).all().reverse();
    res.json({ ok:true, data:{voltageStability,loadBalance,faultRisk,score,history} });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── LINES ─────────────────────────────────────────────────────────────────────
router.get('/lines', (req, res) => {
  try { res.json({ ok:true, data:db.prepare('SELECT * FROM power_lines ORDER BY line_id').all() }); }
  catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── FAULTS ────────────────────────────────────────────────────────────────────
router.get('/faults', (req, res) => {
  try {
    const faults = db.prepare(`SELECT f.*,p.lat,p.lng FROM faults f
      JOIN power_lines p ON f.line_id=p.line_id WHERE f.status='active' ORDER BY f.detected_at DESC`).all();
    res.json({ ok:true, data:faults });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.get('/faults/all', (req, res) => {
  try {
    const faults = db.prepare(`SELECT f.*,p.lat,p.lng FROM faults f
      JOIN power_lines p ON f.line_id=p.line_id ORDER BY f.detected_at DESC LIMIT 50`).all();
    res.json({ ok:true, data:faults });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.patch('/faults/:id/resolve', (req, res) => {
  try {
    db.prepare(`UPDATE faults SET status='resolved',resolved_at=datetime('now') WHERE id=?`).run(req.params.id);
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── RECOMMENDATIONS ───────────────────────────────────────────────────────────
router.get('/recommendations', (req, res) => {
  try {
    const recs = db.prepare(`
      SELECT r.*,p.lat,p.lng,p.pole,p.sector,e.name AS assigned_name
      FROM recommendations r JOIN power_lines p ON r.line_id=p.line_id
      LEFT JOIN electricians e ON r.assigned_to=e.id
      WHERE r.status IN ('pending','assigned')
      ORDER BY CASE r.priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END`).all();
    recs.forEach(rec => {
      const rd = db.prepare(`SELECT risk_pct,status,temperature,rainfall,wind_speed,line_age FROM grid_readings WHERE line_id=? ORDER BY id DESC LIMIT 1`).get(rec.line_id);
      rec.risk_pct    = rd ? rd.risk_pct    : 0;
      rec.line_status = rd ? rd.status      : 'ok';
      rec.temperature = rd ? rd.temperature : 30;
      rec.rainfall    = rd ? rd.rainfall    : 0;
      rec.wind_speed  = rd ? rd.wind_speed  : 10;
      rec.line_age    = rd ? rd.line_age    : 5;
    });
    res.json({ ok:true, data:recs });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.post('/recommendations', (req, res) => {
  try {
    const { line_id, action_type, description, priority } = req.body;
    if (!line_id||!action_type||!description) return res.status(400).json({ ok:false, message:'Missing fields' });
    const r = db.prepare(`INSERT INTO recommendations (line_id,action_type,description,priority) VALUES (?,?,?,?)`)
               .run(line_id,action_type,description,priority||'medium');
    res.json({ ok:true, id:r.lastInsertRowid });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.patch('/recommendations/:id/complete', (req, res) => {
  try {
    db.prepare(`UPDATE recommendations SET status='completed',completed_at=datetime('now') WHERE id=?`).run(req.params.id);
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── ELECTRICIANS ──────────────────────────────────────────────────────────────
router.get('/electricians', (req, res) => {
  try { res.json({ ok:true, data:db.prepare('SELECT * FROM electricians ORDER BY id').all() }); }
  catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.patch('/electricians/:id/status', (req, res) => {
  try {
    const { status } = req.body;
    if (!['available','on-duty','off'].includes(status)) return res.status(400).json({ ok:false, message:'Invalid status' });
    db.prepare('UPDATE electricians SET status=? WHERE id=?').run(status, req.params.id);
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── CALL LOGS ─────────────────────────────────────────────────────────────────
router.get('/calls', (req, res) => {
  try {
    const logs = db.prepare(`SELECT c.*,e.name AS electrician_name,e.phone FROM call_logs c
      JOIN electricians e ON c.electrician_id=e.id ORDER BY c.logged_at DESC LIMIT 30`).all();
    res.json({ ok:true, data:logs });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.post('/calls', (req, res) => {
  try {
    const { electrician_id, fault_id, action, message, response } = req.body;
    if (!electrician_id||!action) return res.status(400).json({ ok:false, message:'Missing fields' });
    const r = db.prepare(`INSERT INTO call_logs (electrician_id,fault_id,action,message,response) VALUES (?,?,?,?,?)`)
               .run(electrician_id, fault_id||null, action, message||null, response||null);
    res.json({ ok:true, id:r.lastInsertRowid });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── SMS NOTIFY ELECTRICIANS (Fast2SMS) ───────────────────────────────────────
router.post('/notify/electricians', async (req, res) => {
  try {
    const { message, numbers } = req.body || {};
    if (!message) return res.status(400).json({ ok:false, message:'message required' });

    const targetNumbers = numbers && String(numbers).trim().length
      ? String(numbers)
      : '9342017020,9500343839';

    const params = new URLSearchParams();
    params.append('route', 'q');
    params.append('sender_id', 'TXTIND');
    params.append('message', message);
    params.append('language', 'english');
    params.append('numbers', targetNumbers);

    const response = await fetch('https://www.fast2sms.com/dev/bulkV2', {
      method: 'POST',
      headers: {
        authorization: FAST2SMS_API_KEY,
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
    });

    const bodyText = await response.text();
    let data;
    try { data = JSON.parse(bodyText); } catch { data = bodyText; }

    if (!response.ok || (data && data.return === false)) {
      return res.status(500).json({ ok:false, message:'SMS API failed', detail:data });
    }

    res.json({ ok:true });
  } catch (e) {
    res.status(500).json({ ok:false, message:e.message });
  }
});

// ── EVENTS ────────────────────────────────────────────────────────────────────
router.get('/events', (req, res) => {
  try { res.json({ ok:true, data:db.prepare(`SELECT * FROM grid_events ORDER BY created_at DESC LIMIT 40`).all() }); }
  catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── EV CONTROL ────────────────────────────────────────────────────────────────
router.post('/ev/reduce', (req, res) => {
  try {
    simulator.setEvReduced(true);
    db.prepare(`INSERT INTO grid_events (event_type,description,severity) VALUES (?,?,?)`).run('EV_REDUCTION','Manual EV reduction triggered','warn');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.post('/ev/restore', (req, res) => {
  try {
    simulator.setEvReduced(false);
    db.prepare(`INSERT INTO grid_events (event_type,description,severity) VALUES (?,?,?)`).run('EV_RESTORE','EV charging restored','info');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── APPLY FAULT / CLEAR FAULT ─────────────────────────────────────────────────
router.post('/fault/apply', (req, res) => {
  try {
    const { line_id } = req.body;
    if (!line_id) return res.status(400).json({ ok:false, message:'line_id required' });
    simulator.applyFault(line_id);
    simulator.simulate(); // immediate tick
    db.prepare(`INSERT INTO grid_events (event_type,line_id,description,severity) VALUES (?,?,?,?)`).run('MANUAL_FAULT',line_id,`Manual fault applied to ${line_id}`,'critical');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.post('/fault/clear', (req, res) => {
  try {
    simulator.clearFault();
    simulator.simulate(); // immediate tick to refresh readings after clear
    db.prepare(`INSERT INTO grid_events (event_type,description,severity) VALUES (?,?,?)`).run('FAULT_CLEARED','Manual fault cleared','info');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── OUTAGE ────────────────────────────────────────────────────────────────────
router.get('/outage/impact', (req, res) => {
  try {
    const fault = db.prepare(`SELECT * FROM faults WHERE status='active' ORDER BY detected_at DESC LIMIT 1`).get();
    if (!fault) return res.json({ ok:true, data:{homes:0,commercial:0,ev:0,fault:null} });
    res.json({ ok:true, data:{homes:fault.homes_affected,commercial:fault.comm_affected,ev:fault.ev_affected,fault} });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── MAP DATA ──────────────────────────────────────────────────────────────────
router.get('/map/data', (req, res) => {
  try {
    const lines = db.prepare(`
      SELECT p.*,r.voltage,r.current_a,r.load_pct,r.risk_pct,r.status,r.temperature,r.rainfall,r.wind_speed,r.line_age
      FROM power_lines p LEFT JOIN grid_readings r ON r.id=(SELECT MAX(id) FROM grid_readings WHERE line_id=p.line_id)
      ORDER BY p.line_id`).all();
    const electricians = db.prepare('SELECT * FROM electricians').all();
    const faults = db.prepare(`SELECT * FROM faults WHERE status='active'`).all();
    res.json({ ok:true, data:{ lines, electricians, faults, substation:{lat:11.021,lng:77.002,name:'Substation-7'} } });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

// ── PROTECTION ────────────────────────────────────────────────────────────────
router.post('/protection/disconnect', (req, res) => {
  try {
    const { line_id } = req.body;
    db.prepare(`INSERT INTO grid_events (event_type,line_id,description,severity) VALUES (?,?,?,?)`).run('DISCONNECT',line_id||'L-23',`Line ${line_id||'L-23'} disconnected`,'critical');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

router.post('/protection/reconnect', (req, res) => {
  try {
    db.prepare(`INSERT INTO grid_events (event_type,description,severity) VALUES (?,?,?)`).run('RECONNECT','All lines reconnected','info');
    res.json({ ok:true });
  } catch(e) { res.status(500).json({ ok:false, message:e.message }); }
});

module.exports = router;
