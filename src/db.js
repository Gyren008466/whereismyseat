const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { DATA_DIR, DB_PATH, ADMIN_USERS, DEFAULT_COLORS } = require("./config");
const { sha256, nowIso } = require("./utils");

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS layouts (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      rows INTEGER NOT NULL,
      cols INTEGER NOT NULL,
      colors_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS layout_cells (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      layout_id INTEGER NOT NULL DEFAULT 1,
      type TEXT NOT NULL,
      row INTEGER NOT NULL,
      col INTEGER NOT NULL,
      seat_code TEXT,
      letter TEXT,
      seat_number INTEGER,
      color TEXT,
      UNIQUE(layout_id, row, col),
      UNIQUE(layout_id, seat_code),
      FOREIGN KEY (layout_id) REFERENCES layouts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS customer_imports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uploaded_at TEXT NOT NULL,
      customer_count INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone_tail TEXT NOT NULL,
      manager TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'manual',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_customers_active ON customers(active);
    CREATE INDEX IF NOT EXISTS idx_customers_phone_tail ON customers(phone_tail);
    CREATE INDEX IF NOT EXISTS idx_customers_manager ON customers(manager);

    CREATE TABLE IF NOT EXISTS seat_assignments (
      customer_id INTEGER PRIMARY KEY,
      seat_code TEXT NOT NULL UNIQUE,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS checkins (
      customer_id INTEGER PRIMARY KEY,
      checked_in_at TEXT NOT NULL,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
    );
  `);

  const customerColumns = db.prepare("PRAGMA table_info(customers)").all().map(column => column.name);
  if (!customerColumns.includes("sort_order")) {
    db.exec("ALTER TABLE customers ADD COLUMN sort_order INTEGER");
    db.exec("UPDATE customers SET sort_order = id WHERE sort_order IS NULL");
  }
  db.exec("UPDATE customers SET sort_order = id WHERE sort_order IS NULL OR sort_order = 0");
  db.exec("CREATE INDEX IF NOT EXISTS idx_customers_sort_order ON customers(sort_order)");

  const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, role, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(username) DO UPDATE SET
      password_hash = excluded.password_hash,
      role = excluded.role
  `);
  for (const user of ADMIN_USERS) {
    insertUser.run(user.username, sha256(user.password), user.role, nowIso());
  }
}

function tx(fn) {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function getUserByUsername(username) {
  return db.prepare("SELECT * FROM users WHERE username = ?").get(username);
}

function getUserByToken(sessionToken) {
  return db.prepare(`
    SELECT users.id, users.username, users.role, sessions.token, sessions.created_at, sessions.last_seen_at
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token = ? AND sessions.active = 1
  `).get(sessionToken);
}

function getActiveSession(userId, ttlMs) {
  const cutoff = new Date(Date.now() - ttlMs).toISOString();
  return db.prepare(`
    SELECT * FROM sessions
    WHERE user_id = ? AND active = 1 AND created_at > ?
    ORDER BY last_seen_at DESC
    LIMIT 1
  `).get(userId, cutoff);
}

function createSession(userId, sessionToken, options = {}) {
  const now = nowIso();
  const exclusive = options.exclusive !== false;
  const maxActive = Math.max(1, Number(options.maxActive || 1));
  if (options.ttlMs) {
    const cutoff = new Date(Date.now() - options.ttlMs).toISOString();
    db.prepare("UPDATE sessions SET active = 0 WHERE user_id = ? AND created_at <= ?").run(userId, cutoff);
  }
  if (exclusive) {
    db.prepare("UPDATE sessions SET active = 0 WHERE user_id = ?").run(userId);
  } else {
    const activeSessions = db.prepare(`
      SELECT id FROM sessions
      WHERE user_id = ? AND active = 1
      ORDER BY last_seen_at ASC, id ASC
    `).all(userId);
    const overflow = activeSessions.length - maxActive + 1;
    if (overflow > 0) {
      const ids = activeSessions.slice(0, overflow).map(session => session.id);
      const placeholders = ids.map(() => "?").join(",");
      db.prepare(`UPDATE sessions SET active = 0 WHERE id IN (${placeholders})`).run(...ids);
    }
  }
  db.prepare(`
    INSERT INTO sessions (user_id, token, created_at, last_seen_at, active)
    VALUES (?, ?, ?, ?, 1)
  `).run(userId, sessionToken, now, now);
}

function touchSession(sessionToken) {
  db.prepare("UPDATE sessions SET last_seen_at = ? WHERE token = ? AND active = 1").run(nowIso(), sessionToken);
}

function closeSession(sessionToken) {
  db.prepare("UPDATE sessions SET active = 0 WHERE token = ?").run(sessionToken);
}

function getLayout() {
  const layout = db.prepare("SELECT * FROM layouts WHERE id = 1").get();
  if (!layout) return null;
  const cells = db.prepare(`
    SELECT type, row, col, seat_code AS seatCode, letter, seat_number AS seatNumber, color
    FROM layout_cells
    WHERE layout_id = 1
    ORDER BY row, col
  `).all();
  return {
    rows: layout.rows,
    cols: layout.cols,
    colors: JSON.parse(layout.colors_json),
    updatedAt: layout.updated_at,
    cells
  };
}

function saveLayout(input) {
  const rows = Number(input.rows || 18);
  const cols = Number(input.cols || 30);
  const colors = input.colors || DEFAULT_COLORS;
  const cells = Array.isArray(input.cells) ? input.cells : [];
  const seenSeatCodes = new Set();
  for (const cell of cells) {
    if (cell.type === "chair") {
      if (!cell.seatCode || seenSeatCodes.has(cell.seatCode)) throw new Error("座位编号重复");
      seenSeatCodes.add(cell.seatCode);
    }
  }
  tx(() => {
    db.prepare(`
      INSERT INTO layouts (id, rows, cols, colors_json, updated_at)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        rows = excluded.rows,
        cols = excluded.cols,
        colors_json = excluded.colors_json,
        updated_at = excluded.updated_at
    `).run(rows, cols, JSON.stringify(colors), nowIso());
    db.prepare("DELETE FROM layout_cells WHERE layout_id = 1").run();
    const insert = db.prepare(`
      INSERT INTO layout_cells (layout_id, type, row, col, seat_code, letter, seat_number, color)
      VALUES (1, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const cell of cells) {
      insert.run(
        cell.type,
        Number(cell.row),
        Number(cell.col),
        cell.seatCode || null,
        cell.letter || null,
        cell.seatNumber || null,
        cell.color || null
      );
    }
    db.prepare(`
      DELETE FROM seat_assignments
      WHERE seat_code NOT IN (
        SELECT seat_code FROM layout_cells WHERE type = 'chair' AND seat_code IS NOT NULL
      )
    `).run();
  });
}

function latestImport() {
  return db.prepare("SELECT * FROM customer_imports ORDER BY uploaded_at DESC, id DESC LIMIT 1").get();
}

function listCustomers() {
  return db.prepare(`
    SELECT
      customers.id,
      customers.name,
      customers.phone_tail AS phoneTail,
      customers.manager,
      customers.sort_order AS sortOrder,
      customers.updated_at AS updatedAt,
      seat_assignments.seat_code AS seatCode,
      checkins.checked_in_at AS checkedInAt
    FROM customers
    LEFT JOIN seat_assignments ON seat_assignments.customer_id = customers.id
    LEFT JOIN checkins ON checkins.customer_id = customers.id
    WHERE customers.active = 1
    ORDER BY customers.sort_order, customers.id
  `).all();
}

function normalizeCustomer(customer) {
  const name = String(customer.name || "").trim();
  const rawPhoneTail = String(customer.phoneTail || customer.phone_tail || "").trim();
  const phoneTail = /^\d{1,3}$/.test(rawPhoneTail) ? rawPhoneTail.padStart(4, "0") : rawPhoneTail;
  const manager = String(customer.manager || "").trim();
  if (!name) throw new Error("客户姓名不能为空");
  if (!/^\d{4}$/.test(phoneTail)) throw new Error(`${name} 的手机尾号必须是4位数字`);
  if (!manager) throw new Error(`${name} 的客户经理不能为空`);
  return { name, phoneTail, manager };
}

function identity(customer) {
  return `${customer.name}|||${customer.phoneTail}|||${customer.manager}`;
}

function compareCustomers(incoming) {
  const oldList = listCustomers();
  const oldByIdentity = new Map();
  const newByIdentity = new Map();
  for (const customer of oldList) {
    const key = identity(customer);
    if (!oldByIdentity.has(key)) oldByIdentity.set(key, []);
    oldByIdentity.get(key).push(customer);
  }
  for (const customer of incoming) {
    const key = identity(customer);
    if (!newByIdentity.has(key)) newByIdentity.set(key, []);
    newByIdentity.get(key).push(customer);
  }
  const added = [];
  const removed = [];
  for (const customer of incoming) {
    const match = oldByIdentity.get(identity(customer))?.shift();
    if (!match) added.push(customer);
  }
  for (const customer of oldList) {
    const match = newByIdentity.get(identity(customer))?.shift();
    if (!match) removed.push(customer);
  }
  return {
    previousImport: latestImport(),
    added,
    removed,
    unchanged: added.length === 0 && removed.length === 0,
    currentCount: oldList.length,
    nextCount: incoming.length
  };
}

function replaceCustomers(incoming) {
  const normalized = incoming.map(normalizeCustomer);
  tx(() => {
    const oldList = listCustomers();
    const oldByIdentity = new Map();
    for (const customer of oldList) {
      const key = identity(customer);
      if (!oldByIdentity.has(key)) oldByIdentity.set(key, []);
      oldByIdentity.get(key).push(customer);
    }
    const keepIds = [];
    const now = nowIso();
    const insert = db.prepare(`
      INSERT INTO customers (name, phone_tail, manager, active, source, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, 1, 'import', ?, ?, ?)
    `);
    normalized.forEach((customer, index) => {
      const sortOrder = index + 1;
      const old = oldByIdentity.get(identity(customer))?.shift();
      if (old) {
        keepIds.push(old.id);
        db.prepare("UPDATE customers SET active = 1, source = 'import', sort_order = ?, updated_at = ? WHERE id = ?").run(sortOrder, now, old.id);
      } else {
        const result = insert.run(customer.name, customer.phoneTail, customer.manager, sortOrder, now, now);
        keepIds.push(Number(result.lastInsertRowid));
      }
    });
    if (keepIds.length) {
      const placeholders = keepIds.map(() => "?").join(",");
      db.prepare(`UPDATE customers SET active = 0, updated_at = ? WHERE active = 1 AND id NOT IN (${placeholders})`).run(now, ...keepIds);
    } else {
      db.prepare("UPDATE customers SET active = 0, updated_at = ? WHERE active = 1").run(now);
    }
    db.prepare("DELETE FROM seat_assignments WHERE customer_id IN (SELECT id FROM customers WHERE active = 0)").run();
    db.prepare("DELETE FROM checkins WHERE customer_id IN (SELECT id FROM customers WHERE active = 0)").run();
    db.prepare("INSERT INTO customer_imports (uploaded_at, customer_count) VALUES (?, ?)").run(now, normalized.length);
  });
}

function addCustomer(input) {
  const customer = normalizeCustomer(input);
  const now = nowIso();
  const nextOrder = (db.prepare("SELECT COALESCE(MAX(sort_order), 0) + 1 AS nextOrder FROM customers WHERE active = 1").get().nextOrder);
  const result = db.prepare(`
    INSERT INTO customers (name, phone_tail, manager, active, source, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, 1, 'manual', ?, ?, ?)
  `).run(customer.name, customer.phoneTail, customer.manager, nextOrder, now, now);
  return Number(result.lastInsertRowid);
}

function updateCustomer(id, input) {
  const customer = normalizeCustomer(input);
  db.prepare(`
    UPDATE customers
    SET name = ?, phone_tail = ?, manager = ?, updated_at = ?
    WHERE id = ? AND active = 1
  `).run(customer.name, customer.phoneTail, customer.manager, nowIso(), Number(id));
}

function deleteCustomer(id) {
  tx(() => {
    db.prepare("UPDATE customers SET active = 0, updated_at = ? WHERE id = ?").run(nowIso(), Number(id));
    db.prepare("DELETE FROM seat_assignments WHERE customer_id = ?").run(Number(id));
    db.prepare("DELETE FROM checkins WHERE customer_id = ?").run(Number(id));
  });
}

function assignSeat(customerId, seatCode) {
  const chair = db.prepare("SELECT * FROM layout_cells WHERE layout_id = 1 AND type = 'chair' AND seat_code = ?").get(seatCode);
  if (!chair) throw new Error("目标椅子不存在");
  const occupied = db.prepare("SELECT * FROM seat_assignments WHERE seat_code = ? AND customer_id != ?").get(seatCode, Number(customerId));
  if (occupied) throw new Error("这个椅子已经有人了");
  const customer = db.prepare("SELECT * FROM customers WHERE id = ? AND active = 1").get(Number(customerId));
  if (!customer) throw new Error("客户不存在");
  db.prepare(`
    INSERT INTO seat_assignments (customer_id, seat_code, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(customer_id) DO UPDATE SET
      seat_code = excluded.seat_code,
      updated_at = excluded.updated_at
  `).run(Number(customerId), seatCode, nowIso());
}

function unassignSeat(customerId) {
  db.prepare("DELETE FROM seat_assignments WHERE customer_id = ?").run(Number(customerId));
}

function checkIn(customerId) {
  const customer = db.prepare("SELECT id FROM customers WHERE id = ? AND active = 1").get(Number(customerId));
  if (!customer) throw new Error("客户不存在");
  db.prepare(`
    INSERT INTO checkins (customer_id, checked_in_at)
    VALUES (?, ?)
    ON CONFLICT(customer_id) DO NOTHING
  `).run(Number(customerId), nowIso());
  return db.prepare("SELECT checked_in_at AS checkedInAt FROM checkins WHERE customer_id = ?").get(Number(customerId));
}

function searchCheckin({ phoneTail, name }) {
  let rows;
  if (phoneTail) {
    rows = db.prepare(`
      SELECT customers.id, customers.name, customers.phone_tail AS phoneTail, customers.manager,
        seat_assignments.seat_code AS seatCode, checkins.checked_in_at AS checkedInAt
      FROM customers
      LEFT JOIN seat_assignments ON seat_assignments.customer_id = customers.id
      LEFT JOIN checkins ON checkins.customer_id = customers.id
      WHERE customers.active = 1 AND customers.phone_tail = ?
      ORDER BY customers.sort_order, customers.id
    `).all(phoneTail);
  } else {
    rows = db.prepare(`
      SELECT customers.id, customers.name, customers.phone_tail AS phoneTail, customers.manager,
        seat_assignments.seat_code AS seatCode, checkins.checked_in_at AS checkedInAt
      FROM customers
      LEFT JOIN seat_assignments ON seat_assignments.customer_id = customers.id
      LEFT JOIN checkins ON checkins.customer_id = customers.id
      WHERE customers.active = 1 AND customers.name LIKE ?
      ORDER BY customers.sort_order, customers.id
      LIMIT 20
    `).all(`%${name}%`);
  }
  return rows;
}

function seatColorMap() {
  const layout = getLayout();
  const map = {};
  if (!layout) return map;
  for (const cell of layout.cells) {
    if (cell.type === "chair") map[cell.seatCode] = cell.color || layout.colors[cell.letter] || DEFAULT_COLORS[cell.letter] || "#2563eb";
  }
  return map;
}

migrate();

module.exports = {
  db,
  getUserByUsername,
  getUserByToken,
  getActiveSession,
  createSession,
  touchSession,
  closeSession,
  getLayout,
  saveLayout,
  listCustomers,
  normalizeCustomer,
  compareCustomers,
  replaceCustomers,
  addCustomer,
  updateCustomer,
  deleteCustomer,
  assignSeat,
  unassignSeat,
  checkIn,
  searchCheckin,
  latestImport,
  seatColorMap
};
