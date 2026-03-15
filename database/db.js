// database/db.js
// Pure-JS SQLite via sql.js — no C++ / Visual Studio required
const initSqlJs = require('sql.js');
const path      = require('path');
const fs        = require('fs');

const DB_FILE = path.join(__dirname, 'smartgrid.db');
let _db        = null;
let _inTx      = false;   // track whether a BEGIN is open

// ── Persist in-memory DB to disk (only call outside active transaction) ──────
function persist() {
  if (!_db) return;
  fs.writeFileSync(DB_FILE, Buffer.from(_db.export()));
}

// ── Convert @named params object → positional array ──────────────────────────
function namedToPos(sql, obj) {
  const matches = sql.match(/@\w+/g) || [];
  return matches.map(m => {
    const k = m.slice(1);
    return obj[k] !== undefined ? obj[k] : null;
  });
}

// ── Convert row arrays → plain objects ───────────────────────────────────────
function toObj(columns, row) {
  const o = {};
  columns.forEach((c, i) => { o[c] = row[i]; });
  return o;
}

// ── Normalise args: named-object or positional array ─────────────────────────
function normalise(sql, args) {
  if (args.length === 0) return [];
  if (args.length === 1 && args[0] !== null && typeof args[0] === 'object' && !Array.isArray(args[0])) {
    return namedToPos(sql, args[0]);
  }
  // Wrap primitives in array for sql.js
  return args.flat();
}

// ── Prepared-statement shim ───────────────────────────────────────────────────
function makePrepared(sql) {
  return {
    // run() → { lastInsertRowid }
    run(...args) {
      const params = normalise(sql, args);
      _db.run(sql, params);
      // Only persist when NOT inside an explicit transaction
      if (!_inTx) persist();
      const r = _db.exec('SELECT last_insert_rowid() AS id');
      const lastInsertRowid = (r.length && r[0].values.length) ? r[0].values[0][0] : 0;
      return { lastInsertRowid };
    },
    // get() → first row as object, or undefined
    get(...args) {
      const params = normalise(sql, args);
      const result = _db.exec(sql, params);
      if (!result.length || !result[0].values.length) return undefined;
      return toObj(result[0].columns, result[0].values[0]);
    },
    // all() → array of objects
    all(...args) {
      const params = normalise(sql, args);
      const result = _db.exec(sql, params);
      if (!result.length) return [];
      return result[0].values.map(row => toObj(result[0].columns, row));
    },
  };
}

// ── Public db proxy (mirrors better-sqlite3 surface used in this app) ─────────
const db = {
  prepare(sql) { return makePrepared(sql); },

  // exec() for DDL / multi-statement strings — always persists after
  exec(sql) {
    _db.run(sql);
    if (!_inTx) persist();
  },

  // begin / commit / rollback helpers used by simulator
  begin()    { _db.run('BEGIN');    _inTx = true;  },
  commit()   { _db.run('COMMIT');   _inTx = false; persist(); },
  rollback() { try { _db.run('ROLLBACK'); } catch(_){} _inTx = false; },

  pragma() {},  // no-op — not needed for sql.js
};

// ── Init — must be awaited once at startup ────────────────────────────────────
async function initDb() {
  if (_db) return db;  // already initialised
  const SQL = await initSqlJs();
  if (fs.existsSync(DB_FILE)) {
    _db = new SQL.Database(fs.readFileSync(DB_FILE));
  } else {
    _db = new SQL.Database();
  }
  return db;
}

module.exports = { initDb, db };
