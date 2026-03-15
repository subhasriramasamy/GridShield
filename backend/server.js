// backend/server.js
require('dotenv').config();
const express    = require('express');
const cors       = require('cors');
const path       = require('path');
const { initDb } = require('../database/db');

// this is a comment

// Change default port from 3000 to 4000
const PORT = process.env.PORT || 4000;

async function start() {
  // ── 1. Init database first — all other modules depend on it ───────────────
  await initDb();
  console.log('✅  Database ready');

  // ── 2. Load modules that use db (after initDb resolves) ───────────────────
  const apiRoutes = require('./routes/api');
  const simulator = require('./gridSimulator');

  // ── 3. Express app ────────────────────────────────────────────────────────
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use(express.static(path.join(__dirname, '../frontend')));
  app.use('/api', apiRoutes);
  // Catch-all: serve index.html for any non-API route
  app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../frontend/index.html'));
  });

  // ── 4. Start grid simulator ───────────────────────────────────────────────
  simulator.simulate();                            // run once immediately
  setInterval(() => simulator.simulate(), 30000);  // then every 30 s
  console.log('⚡ Grid simulator started — refreshing every 30s');

  // ── 5. Listen ─────────────────────────────────────────────────────────────
  app.listen(PORT, () => {
    console.log(`\n✅  SmartGrid AI running → http://localhost:${PORT}\n`);
  });
}

start().catch(err => {
  console.error('❌ Startup failed:', err);
  process.exit(1);
});
