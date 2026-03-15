# ⚡ SmartGrid AI — Control Center
### Full-Stack Web Application · Node.js + Express + SQLite + Leaflet

---

## 🗂 Project Structure

```
smartgrid/
├── backend/
│   ├── server.js           ← Express server entry point
│   ├── gridSimulator.js    ← Auto-generates sensor data every 30s
│   └── routes/
│       └── api.js          ← All REST API endpoints
├── database/
│   ├── db.js               ← SQLite connection module
│   ├── seed.js             ← Creates tables + seeds initial data
│   └── smartgrid.db        ← Auto-created SQLite database file
├── frontend/
│   ├── index.html          ← Main HTML shell
│   ├── css/style.css       ← All styles
│   └── js/
│       ├── api.js          ← Frontend API client
│       └── app.js          ← All 12 feature renderers
├── .env                    ← Environment config (PORT=3000)
└── package.json
```

---

## 🚀 How to Run in VS Code

### Step 1 — Prerequisites
Make sure you have **Node.js** installed:
```
https://nodejs.org  (download LTS version)
```
Check: open VS Code terminal → `node -v`  (should print v18+ or v20+)

---

### Step 2 — Open Project in VS Code
1. Open VS Code
2. `File → Open Folder` → select the `smartgrid` folder
3. Open the **Terminal** (`Ctrl + \`` ` or `View → Terminal`)

---

### Step 3 — Install Dependencies
In the VS Code terminal:
```bash
npm install
```
This installs: `express`, `cors`, `better-sqlite3`, `dotenv`, `nodemon`

---

### Step 4 — Seed the Database
```bash
npm run seed
```
This creates `database/smartgrid.db` with all tables and initial data.
You should see: ✅  Database seeded successfully

---

### Step 5 — Start the Server
```bash
npm start
```
Or for **auto-reload** on file changes (recommended for development):
```bash
npm run dev
```

---

### Step 6 — Open in Browser
Visit: **http://localhost:3000**

That's it! The full app runs at localhost:3000

---

## 📡 API Endpoints

| Method | Endpoint                      | Description                        |
|--------|-------------------------------|------------------------------------|
| GET    | /api/grid/live                | Latest readings for all lines      |
| GET    | /api/grid/history/:lineId     | Historical readings for a line     |
| GET    | /api/grid/health              | Grid stability score               |
| GET    | /api/lines                    | All power lines                    |
| GET    | /api/faults                   | Active faults                      |
| PATCH  | /api/faults/:id/resolve       | Resolve a fault                    |
| GET    | /api/recommendations          | Pending recommendations            |
| PATCH  | /api/recommendations/:id/complete | Mark recommendation done       |
| GET    | /api/electricians             | All electricians                   |
| GET    | /api/calls                    | Call log history                   |
| POST   | /api/calls                    | Log a new call                     |
| GET    | /api/events                   | Grid event log                     |
| GET    | /api/map/data                 | All data for map view              |
| POST   | /api/ev/reduce                | Reduce EV charging 30%             |
| POST   | /api/ev/restore               | Restore EV charging                |
| GET    | /api/outage/impact            | Outage impact prediction           |
| POST   | /api/protection/disconnect    | Log line disconnect event          |
| POST   | /api/protection/reconnect     | Log reconnect event                |

---

## 🗄 Database Tables

- **power_lines** — Static line config (id, pole, sector, lat/lng, zone)
- **grid_readings** — Time-series sensor data (voltage, current, load, risk)
- **electricians** — Field crew registry
- **faults** — Detected fault records with cause & impact
- **recommendations** — AI action plans
- **call_logs** — Emergency call history
- **grid_events** — System event log

---

## ⚙ Technologies

| Layer    | Technology              |
|----------|-------------------------|
| Frontend | HTML5, CSS3, Vanilla JS |
| Charts   | Chart.js                |
| Maps     | Leaflet.js + OpenStreetMap |
| Backend  | Node.js + Express       |
| Database | SQLite (better-sqlite3) |
| Dev      | Nodemon                 |
