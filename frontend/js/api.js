// frontend/js/api.js
const API = {
  BASE: '/api',
  async get(path) {
    const res = await fetch(this.BASE + path);
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  async post(path, body) {
    const res = await fetch(this.BASE + path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  async patch(path, body) {
    const res = await fetch(this.BASE + path, { method:'PATCH', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  getLive()            { return this.get('/grid/live'); },
  getHistory(id)       { return this.get(`/grid/history/${id}`); },
  getHealth()          { return this.get('/grid/health'); },
  getLines()           { return this.get('/lines'); },
  getFaults()          { return this.get('/faults'); },
  getAllFaults()        { return this.get('/faults/all'); },
  resolveFault(id)     { return this.patch(`/faults/${id}/resolve`); },
  getRecs()            { return this.get('/recommendations'); },
  completeRec(id)      { return this.patch(`/recommendations/${id}/complete`); },
  getElec()            { return this.get('/electricians'); },
  setElecStatus(id,s)  { return this.patch(`/electricians/${id}/status`,{status:s}); },
  getCalls()           { return this.get('/calls'); },
  logCall(body)        { return this.post('/calls',body); },
  getEvents()          { return this.get('/events'); },
  getMapData()         { return this.get('/map/data'); },
  reduceEV()           { return this.post('/ev/reduce',{}); },
  restoreEV()          { return this.post('/ev/restore',{}); },
  getOutage()          { return this.get('/outage/impact'); },
  applyFault(line_id)  { return this.post('/fault/apply',{line_id}); },
  clearFault()         { return this.post('/fault/clear',{}); },
  disconnect(lid)      { return this.post('/protection/disconnect',{line_id:lid}); },
  reconnect()          { return this.post('/protection/reconnect',{}); },
};
