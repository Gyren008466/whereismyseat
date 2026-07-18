const { DatabaseSync } = require("node:sqlite");

const dbPath = process.argv[2] || "data/seat-arranger.sqlite";
const db = new DatabaseSync(dbPath);

const seatCount = db.prepare("SELECT COUNT(*) AS n FROM layout_cells WHERE type = 'chair'").get().n;
const customerCount = db.prepare("SELECT COUNT(*) AS n FROM customers WHERE active = 1").get().n;
const assignedCount = db.prepare(`
  SELECT COUNT(*) AS n
  FROM seat_assignments
  WHERE customer_id IN (SELECT id FROM customers WHERE active = 1)
`).get().n;
const checkedInCount = db.prepare(`
  SELECT COUNT(*) AS n
  FROM checkins
  WHERE customer_id IN (SELECT id FROM customers WHERE active = 1)
`).get().n;
const managerCount = db.prepare("SELECT COUNT(DISTINCT manager) AS n FROM customers WHERE active = 1").get().n;

db.close();

console.log(JSON.stringify({
  seatCount,
  emptySeatCount: seatCount - assignedCount,
  customerCount,
  assignedCount,
  unassignedCount: customerCount - assignedCount,
  checkedInCount,
  managerCount
}, null, 2));
