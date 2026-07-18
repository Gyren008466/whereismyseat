const { db } = require("../src/db");

const base = "http://localhost:3000";
const jar = {};

async function waitReady() {
  for (let i = 0; i < 20; i++) {
    try {
      const response = await fetch(base + "/");
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error("server not ready");
}

async function req(path, options = {}) {
  options.headers = {
    "content-type": "application/json",
    cookie: jar.cookie || "",
    ...(options.headers || {})
  };
  const response = await fetch(base + path, options);
  const setCookie = response.headers.get("set-cookie");
  if (setCookie) jar.cookie = setCookie.split(";")[0];
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  if (!response.ok) throw new Error(`${path} ${response.status} ${text}`);
  return data;
}

async function main() {
  db.prepare("UPDATE sessions SET active = 0").run();
  const login = await req("/api/login", {
    method: "POST",
    body: JSON.stringify({ username: "adminA", password: process.env.ADMIN_A_PASSWORD })
  });
  await req("/api/layout", {
    method: "PUT",
    body: JSON.stringify({
      rows: 4,
      cols: 6,
      colors: {
        A: "#ef4444", B: "#22c55e", C: "#2563eb", D: "#d97706", E: "#db2777",
        F: "#0891b2", G: "#7c3aed", H: "#65a30d", I: "#475569", J: "#e11d48"
      },
      cells: [
        { type: "chair", row: 1, col: 1, letter: "A", seatNumber: 1, seatCode: "A1", color: "#ef4444" },
        { type: "chair", row: 1, col: 2, letter: "A", seatNumber: 2, seatCode: "A2", color: "#ef4444" },
        { type: "chair", row: 2, col: 1, letter: "B", seatNumber: 1, seatCode: "B1", color: "#22c55e" },
        { type: "aisle", row: 3, col: 1 }
      ]
    })
  });
  const csv = `客户姓名,手机尾号后四位数（切勿上传完整手机号）,客户经理名字
张三,1234,王经理
李四,5678,王经理
`;
  const preview = await req("/api/customers/preview", {
    method: "POST",
    body: JSON.stringify({ filename: "test.csv", text: csv })
  });
  const commit = await req("/api/customers/commit", {
    method: "POST",
    body: JSON.stringify({ customers: preview.customers })
  });
  const customerId = commit.customers[0].id;
  await req("/api/assignments", {
    method: "POST",
    body: JSON.stringify({ customerId, seatCode: "A1" })
  });
  const search = await req("/api/checkin/search?phoneTail=1234");
  const checkin = await req(`/api/checkin/${customerId}`, { method: "POST", body: "{}" });
  const qr = await fetch(base + "/api/checkin/qr.svg").then(response => response.text());
  const doc = await fetch(base + "/api/exports/signin.docx", {
    headers: { cookie: jar.cookie }
  }).then(response => response.arrayBuffer());
  console.log(JSON.stringify({
    login: login.user.username,
    added: preview.comparison.added.length,
    customers: commit.customers.length,
    seat: search.results[0].seatCode,
    checkedIn: Boolean(checkin.checkedInAt),
    qr: qr.slice(0, 4),
    docBytes: doc.byteLength
  }));
}

waitReady().then(main).catch(error => {
  console.error(error.message);
  process.exit(1);
});
