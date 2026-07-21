const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { URL } = require("node:url");
const { PORT, ROOT_DIR, SESSION_TTL_MS } = require("./config");
const { json, text, readJson, sha256, token, formatCnTime, sendDownload } = require("./utils");
const { parseUpload, REQUIRED_HEADERS } = require("./csv");
const { qrSvg } = require("./qrcode");
const { checkinCsv, signInDoc } = require("./exports");
const store = require("./db");

const PUBLIC_DIR = path.join(ROOT_DIR, "public");
const APP_BASE_PATH = normalizeAppBasePath(process.env.APP_BASE_PATH || "/whereismyseat");

function normalizeAppBasePath(value) {
  const normalized = String(value || "").trim().replace(/^\/?/, "/").replace(/\/+$/, "");
  return normalized === "/" ? "" : normalized;
}

function matchedAppBasePath(pathname) {
  if (!APP_BASE_PATH) return "";
  return pathname === APP_BASE_PATH || pathname.startsWith(`${APP_BASE_PATH}/`) ? APP_BASE_PATH : "";
}

function stripAppBasePath(pathname, appBasePath) {
  if (!appBasePath) return pathname;
  return pathname.slice(appBasePath.length) || "/";
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  return Object.fromEntries(header.split(";").map(part => {
    const index = part.indexOf("=");
    if (index === -1) return null;
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1))];
  }).filter(Boolean));
}

function setSessionCookie(res, sessionToken) {
  res.setHeader("set-cookie", `sid=${encodeURIComponent(sessionToken)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
}

function clearSessionCookie(res) {
  res.setHeader("set-cookie", "sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0");
}

function getRequestUser(req) {
  const sessionToken = parseCookies(req).sid;
  if (!sessionToken) return null;
  const user = store.getUserByToken(sessionToken);
  if (!user) return null;
  const createdAt = new Date(user.created_at).getTime();
  if (Date.now() - createdAt > SESSION_TTL_MS) {
    store.closeSession(sessionToken);
    return null;
  }
  store.touchSession(sessionToken);
  return user;
}

function requireUser(req, res) {
  const user = getRequestUser(req);
  if (!user) {
    json(res, 401, { error: "请先登录" });
    return null;
  }
  return user;
}

function requireSuperAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== "super_admin") {
    json(res, 403, { error: "暂无权限" });
    return null;
  }
  return user;
}

function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (!["super_admin", "admin"].includes(user.role)) {
    json(res, 403, { error: "暂无权限" });
    return null;
  }
  return user;
}

function publicBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  const proto = req.headers["x-forwarded-proto"] || "http";
  return `${proto}://${req.headers.host}${req.appBasePath || ""}`;
}

function localLanBaseUrls(appBasePath = "") {
  const networks = os.networkInterfaces();
  const urls = [];
  for (const entries of Object.values(networks)) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal && /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[0-1])\./.test(entry.address)) {
        urls.push(`http://${entry.address}:${PORT}${appBasePath}`);
      }
    }
  }
  return [...new Set(urls)];
}

function checkinTarget(req, url) {
  const explicit = url.searchParams.get("target");
  if (explicit) {
    const parsed = new URL(explicit);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("签到链接必须是 http 或 https");
    return parsed.toString();
  }
  return `${publicBaseUrl(req)}/checkin`;
}

async function routeApi(req, res, url) {
  try {
    if (req.method === "POST" && url.pathname === "/api/login") {
      const body = await readJson(req);
      const user = store.getUserByUsername(body.username);
      if (!user || user.password_hash !== sha256(body.password || "")) {
        json(res, 401, { error: "账号或密码错误" });
        return;
      }
      const isManagerViewer = user.role === "manager_viewer";
      const active = isManagerViewer ? null : store.getActiveSession(user.id, SESSION_TTL_MS);
      if (active && !body.force) {
        json(res, 409, {
          error: "目前账号管理员正在使用，请联系管理员",
          takeoverAvailable: true
        });
        return;
      }
      const sessionToken = token();
      store.createSession(user.id, sessionToken, {
        exclusive: !isManagerViewer,
        maxActive: isManagerViewer ? 30 : 1,
        ttlMs: SESSION_TTL_MS
      });
      setSessionCookie(res, sessionToken);
      json(res, 200, { user: { username: user.username, role: user.role } });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/logout") {
      const sessionToken = parseCookies(req).sid;
      if (sessionToken) store.closeSession(sessionToken);
      clearSessionCookie(res);
      json(res, 200, { ok: true });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/me") {
      const user = requireUser(req, res);
      if (!user) return;
      json(res, 200, { user: { username: user.username, role: user.role } });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/status") {
      const user = requireUser(req, res);
      if (!user) return;
      const customers = store.listCustomers();
      const layout = store.getLayout();
      const chairCount = layout ? layout.cells.filter(cell => cell.type === "chair").length : 0;
      const assignedCount = customers.filter(c => c.seatCode).length;
      const checkedInCount = customers.filter(c => c.checkedInAt).length;
      const managerMap = new Map();
      for (const customer of customers) {
        if (!managerMap.has(customer.manager)) {
          managerMap.set(customer.manager, {
            manager: customer.manager,
            customerCount: 0,
            assignedCount: 0,
            checkedInCount: 0
          });
        }
        const stat = managerMap.get(customer.manager);
        stat.customerCount += 1;
        if (customer.seatCode) stat.assignedCount += 1;
        if (customer.checkedInAt) stat.checkedInCount += 1;
      }
      const managerStats = [...managerMap.values()].map(stat => ({
        ...stat,
        checkinRate: stat.customerCount ? Math.round(stat.checkedInCount / stat.customerCount * 100) : 0
      }));
      json(res, 200, {
        user: { username: user.username, role: user.role },
        hasLayout: Boolean(layout),
        customerCount: customers.length,
        assignedCount,
        unassignedCount: customers.length - assignedCount,
        checkedInCount,
        seatCount: chairCount,
        emptySeatCount: Math.max(0, chairCount - assignedCount),
        managerStats
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/layout") {
      const user = requireAdmin(req, res);
      if (!user) return;
      json(res, 200, { layout: store.getLayout() });
      return;
    }

    if (req.method === "PUT" && url.pathname === "/api/layout") {
      const user = requireSuperAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      store.saveLayout(body);
      json(res, 200, { ok: true, layout: store.getLayout() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/customers/template") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const buffer = Buffer.from("\uFEFF" + REQUIRED_HEADERS.join(",") + "\r\n", "utf8");
      sendDownload(res, "客户名单模板.csv", buffer, "text/csv; charset=utf-8");
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/customers") {
      const user = requireUser(req, res);
      if (!user) return;
      json(res, 200, { customers: store.listCustomers() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/customers/preview") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      const parsed = parseUpload(body).map(customer => store.normalizeCustomer({
        name: String(customer.name || "").trim(),
        phoneTail: String(customer.phoneTail || "").trim(),
        manager: String(customer.manager || "").trim()
      }));
      const comparison = store.compareCustomers(parsed);
      json(res, 200, {
        customers: parsed,
        comparison: {
          previousTime: comparison.previousImport ? formatCnTime(comparison.previousImport.uploaded_at) : null,
          added: comparison.added,
          removed: comparison.removed,
          unchanged: comparison.unchanged,
          currentCount: comparison.currentCount,
          nextCount: comparison.nextCount
        }
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/customers/commit") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      store.replaceCustomers(body.customers || []);
      json(res, 200, { ok: true, customers: store.listCustomers() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/customers") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      const id = store.addCustomer(body);
      json(res, 200, { ok: true, id, customers: store.listCustomers() });
      return;
    }

    const customerMatch = /^\/api\/customers\/(\d+)$/.exec(url.pathname);
    if (customerMatch && req.method === "PATCH") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      store.updateCustomer(customerMatch[1], body);
      json(res, 200, { ok: true, customers: store.listCustomers() });
      return;
    }
    if (customerMatch && req.method === "DELETE") {
      const user = requireAdmin(req, res);
      if (!user) return;
      store.deleteCustomer(customerMatch[1]);
      json(res, 200, { ok: true, customers: store.listCustomers() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/assignments") {
      const user = requireAdmin(req, res);
      if (!user) return;
      json(res, 200, { layout: store.getLayout(), customers: store.listCustomers() });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/assignments") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const body = await readJson(req);
      store.assignSeat(body.customerId, body.seatCode);
      json(res, 200, { ok: true, customers: store.listCustomers() });
      return;
    }

    const assignmentMatch = /^\/api\/assignments\/(\d+)$/.exec(url.pathname);
    if (assignmentMatch && req.method === "DELETE") {
      const user = requireAdmin(req, res);
      if (!user) return;
      store.unassignSeat(assignmentMatch[1]);
      json(res, 200, { ok: true, customers: store.listCustomers() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/checkin/search") {
      const phoneTail = url.searchParams.get("phoneTail");
      const name = url.searchParams.get("name");
      if (phoneTail && !/^\d{4}$/.test(phoneTail)) {
        json(res, 400, { error: "请输入4位手机尾号" });
        return;
      }
      if (!phoneTail && !name) {
        json(res, 400, { error: "请输入查询信息" });
        return;
      }
      const seatColors = store.seatColorMap();
      const results = store.searchCheckin({ phoneTail, name }).map(row => ({
        ...row,
        seatColor: row.seatCode ? seatColors[row.seatCode] || "#2563eb" : "#64748b"
      }));
      json(res, 200, { results });
      return;
    }

    const checkinMatch = /^\/api\/checkin\/(\d+)$/.exec(url.pathname);
    if (checkinMatch && req.method === "POST") {
      const status = store.checkIn(checkinMatch[1]);
      json(res, 200, { ok: true, checkedInAt: status.checkedInAt });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/checkin/qr.svg") {
      const svg = qrSvg(checkinTarget(req, url));
      text(res, 200, svg, "image/svg+xml; charset=utf-8");
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/checkin/link-info") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const publicUrl = `${publicBaseUrl(req)}/checkin`;
      const lanBases = localLanBaseUrls(req.appBasePath || "");
      json(res, 200, {
        publicUrl,
        lanUrl: lanBases[0] ? `${lanBases[0]}/checkin` : null,
        lanUrls: lanBases.map(base => `${base}/checkin`)
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/exports/checkins.csv") {
      const user = requireAdmin(req, res);
      if (!user) return;
      sendDownload(res, "签到情况.csv", checkinCsv(store.listCustomers()), "text/csv; charset=utf-8");
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/exports/signin.docx") {
      const user = requireAdmin(req, res);
      if (!user) return;
      const file = await signInDoc(store.listCustomers());
      sendDownload(res, file.filename, file.buffer, file.contentType);
      return;
    }

    json(res, 404, { error: "接口不存在" });
  } catch (error) {
    json(res, 400, { error: error.message || "请求失败" });
  }
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";
  if (pathname === "/checkin") pathname = "/checkin.html";
  const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    text(res, 403, "Forbidden");
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      text(res, 404, "Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const types = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".svg": "image/svg+xml; charset=utf-8",
      ".png": "image/png"
    };
    res.writeHead(200, { "content-type": types[ext] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (APP_BASE_PATH && url.pathname === APP_BASE_PATH) {
    res.writeHead(308, { location: `${APP_BASE_PATH}/${url.search}` });
    res.end();
    return;
  }
  req.appBasePath = matchedAppBasePath(url.pathname);
  url.pathname = stripAppBasePath(url.pathname, req.appBasePath);
  if (url.pathname.startsWith("/api/")) {
    routeApi(req, res, url);
    return;
  }
  serveStatic(req, res, url);
});

server.listen(PORT, () => {
  console.log(`Seat arranger running at http://127.0.0.1:${PORT}`);
  console.log("Login passwords are loaded from ADMIN_A_PASSWORD, ADMIN_B_PASSWORD, and MANAGER_VIEW_PASSWORD.");
});
