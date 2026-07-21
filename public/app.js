const app = document.getElementById("app");
const toastEl = document.getElementById("toast");
const CHAIR_AUTOSAVE_MS = 5000;

const letters = [..."ABCDEFGHIJ".split(""), "空"];
const defaultColors = {
  A: "#ef4444", B: "#22c55e", C: "#2563eb", D: "#d97706", E: "#db2777",
  F: "#0891b2", G: "#7c3aed", H: "#65a30d", I: "#475569", J: "#e11d48",
  空: "#64748b"
};
const UNASSIGNED_VIEW = "__unassigned__";
const APP_BASE_PATH = (() => {
  const marker = "/whereismyseat";
  return location.pathname === marker || location.pathname.startsWith(`${marker}/`) ? marker : "";
})();
const FIXED_CHECKIN_URL = "https://hellonico.xyz/whereismyseat/checkin";

const state = {
  user: null,
  view: "home",
  layout: null,
  customers: [],
  chairBrush: "chair",
  chairPreview: false,
  chairDirty: false,
  chairAutoSaving: false,
  chairAutoSaveFailed: false,
  activeLetter: "A",
  colors: { ...defaultColors },
  importPreview: null,
  selectedManager: null,
  selectedManagerDetail: null,
  checkinUrl: null,
  checkinLinkInfo: null,
  managerFilter: "all",
  managerSearch: "",
  assignGuideCollapsed: localStorage.getItem("assignGuideCollapsed") === "1",
  pan: { x: -360, y: -230 },
  zoom: 1
};

setInterval(autoSaveChairLayout, CHAIR_AUTOSAVE_MS);

function toast(message) {
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastEl.timer);
  toastEl.timer = setTimeout(() => toastEl.hidden = true, 2600);
}

function withBasePath(path) {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return `${APP_BASE_PATH}${normalized}`;
}

function absoluteAppUrl(path) {
  return `${location.origin}${withBasePath(path)}`;
}

async function api(url, options = {}) {
  const requestUrl = /^https?:\/\//.test(url) ? url : withBasePath(url);
  const response = await fetch(requestUrl, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    credentials: "same-origin",
    ...options
  });
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(data.error || data || "请求失败");
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}

function h(strings, ...values) {
  return strings.map((part, index) => part + (values[index] ?? "")).join("");
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function formatCheckinTime(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date).replace(/\//g, "-");
}

function isManagerViewer() {
  return state.user?.role === "manager_viewer";
}

function roleLabel() {
  if (state.user.role === "super_admin") return "最高权限";
  if (state.user.role === "manager_viewer") return "客户经理查看";
  return "管理员";
}

function managerNames() {
  return [...new Set(state.customers.map(customer => customer.manager))];
}

async function enterAfterLogin() {
  if (isManagerViewer()) {
    await loadCustomers();
    state.selectedManagerDetail = state.selectedManagerDetail || managerNames()[0] || "";
    state.view = "managerDetail";
    render();
    return;
  }
  await loadStatus();
  render();
}

function customerDuplicateKey(customer) {
  return [
    String(customer.name || "").trim(),
    String(customer.phoneTail || "").trim(),
    String(customer.manager || "").trim()
  ].join("|||");
}

function customerDuplicateInfo(customers) {
  const groups = new Map();
  customers.forEach((customer, index) => {
    const key = customerDuplicateKey(customer);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ customer, index });
  });

  const duplicateIds = new Set();
  const duplicateIndexes = new Set();
  let extraCount = 0;
  for (const group of groups.values()) {
    if (group.length <= 1) continue;
    extraCount += group.length - 1;
    group.forEach(({ customer, index }) => {
      if (customer.id != null) duplicateIds.add(String(customer.id));
      duplicateIndexes.add(index);
    });
  }
  return { extraCount, duplicateIds, duplicateIndexes };
}

function snapshotFilename(date = new Date()) {
  const pad = value => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}：${pad(date.getMinutes())}`;
  return `光启汇南京站排座_${stamp}.png`;
}

function canvasToBlob(canvas) {
  return new Promise(resolve => canvas.toBlob(resolve, "image/png", 1));
}

async function prepareBlobSaver(filename) {
  if (window.showSaveFilePicker) {
    const handle = await window.showSaveFilePicker({
      suggestedName: filename,
      types: [{ description: "PNG 图片", accept: { "image/png": [".png"] } }]
    });
    return async blob => {
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
    };
  }
  return async blob => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
}

function roundRectPath(context, x, y, width, height, radius) {
  const safeRadius = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + safeRadius, y);
  context.lineTo(x + width - safeRadius, y);
  context.quadraticCurveTo(x + width, y, x + width, y + safeRadius);
  context.lineTo(x + width, y + height - safeRadius);
  context.quadraticCurveTo(x + width, y + height, x + width - safeRadius, y + height);
  context.lineTo(x + safeRadius, y + height);
  context.quadraticCurveTo(x, y + height, x, y + height - safeRadius);
  context.lineTo(x, y + safeRadius);
  context.quadraticCurveTo(x, y, x + safeRadius, y);
  context.closePath();
}

function drawRoundedRect(context, x, y, width, height, radius, fill, stroke, lineWidth = 1) {
  roundRectPath(context, x, y, width, height, radius);
  if (fill) {
    context.fillStyle = fill;
    context.fill();
  }
  if (stroke) {
    context.strokeStyle = stroke;
    context.lineWidth = lineWidth;
    context.stroke();
  }
}

function fitText(context, text, maxWidth, maxFontSize, minFontSize, weight = 800) {
  for (let size = maxFontSize; size >= minFontSize; size -= 1) {
    context.font = `${weight} ${size}px Arial, "Microsoft YaHei", sans-serif`;
    if (context.measureText(text).width <= maxWidth) return size;
  }
  context.font = `${weight} ${minFontSize}px Arial, "Microsoft YaHei", sans-serif`;
  return minFontSize;
}

function buildAssignmentSnapshotCanvas() {
  if (!state.layout) throw new Error("当前没有可生成的座位画布");
  const scale = 2;
  const cellWidth = 74;
  const cellHeight = 42;
  const gap = 10;
  const padding = 64;
  const ledWidth = 280;
  const ledHeight = 40;
  const headerHeight = 120;
  const gridWidth = state.layout.cols * cellWidth + (state.layout.cols - 1) * gap;
  const gridHeight = state.layout.rows * cellHeight + (state.layout.rows - 1) * gap;
  const width = Math.max(gridWidth + padding * 2, ledWidth + padding * 2);
  const height = headerHeight + gridHeight + padding;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;

  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  context.fillStyle = "#2f3136";
  context.fillRect(0, 0, width, height);

  context.fillStyle = "#ffffff";
  context.fillRect((width - ledWidth) / 2, 28, ledWidth, ledHeight);
  context.fillStyle = "#111827";
  context.font = '900 26px Arial, "Microsoft YaHei", sans-serif';
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText("LED", width / 2, 28 + ledHeight / 2);

  const assignedBySeat = new Map(state.customers.filter(customer => customer.seatCode).map(customer => [customer.seatCode, customer]));
  const chairCells = state.layout.cells.filter(cell => cell.type === "chair");
  const totalCustomers = state.customers.length;
  const assignedCount = state.customers.filter(customer => customer.seatCode).length;
  const unassignedCount = totalCustomers - assignedCount;
  const emptySeatCount = chairCells.filter(cell => !assignedBySeat.has(cell.seatCode)).length;
  context.fillStyle = "rgba(255,255,255,.82)";
  context.font = '800 14px Arial, "Microsoft YaHei", sans-serif';
  context.fillText(`客户 ${totalCustomers} 人 · 已排座 ${assignedCount} 人 · 未排座 ${unassignedCount} 人 · 空座 ${emptySeatCount} 个`, width / 2, 88);

  const cells = new Map(state.layout.cells.map(cell => [cellKey(cell.row, cell.col), cell]));
  const startX = (width - gridWidth) / 2;
  const startY = headerHeight;
  for (let row = 1; row <= state.layout.rows; row += 1) {
    for (let col = 1; col <= state.layout.cols; col += 1) {
      const cell = cells.get(cellKey(row, col));
      if (!cell) continue;
      const x = startX + (col - 1) * (cellWidth + gap);
      const y = startY + (row - 1) * (cellHeight + gap);
      if (cell.type === "aisle") {
        drawRoundedRect(context, x, y, cellWidth, cellHeight, 5, "#d9dee8", null);
        context.fillStyle = "#8fa0b8";
        context.font = '800 16px Arial, "Microsoft YaHei", sans-serif';
        context.fillText("道", x + cellWidth / 2, y + cellHeight / 2);
        continue;
      }

      const customer = assignedBySeat.get(cell.seatCode);
      const color = cell.color || state.colors[cell.letter] || "#2563eb";
      drawRoundedRect(context, x, y, cellWidth, cellHeight, 5, "#ffffff", color, 1.6);
      if (customer) {
        context.fillStyle = color;
        context.font = '900 10px Arial, "Microsoft YaHei", sans-serif';
        context.textAlign = "left";
        context.textBaseline = "top";
        context.fillText(cell.seatCode, x + 6, y + 5);

        context.fillStyle = color;
        context.globalAlpha = .14;
        context.font = '900 28px Arial, "Microsoft YaHei", sans-serif';
        context.textAlign = "right";
        context.textBaseline = "bottom";
        context.fillText(cell.seatCode, x + cellWidth - 4, y + cellHeight + 1);
        context.globalAlpha = 1;

        context.fillStyle = "#111827";
        fitText(context, customer.name, cellWidth - 10, 15, 11, 900);
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(customer.name, x + cellWidth / 2, y + cellHeight / 2 + 4);
      } else {
        context.fillStyle = color;
        context.font = '900 13px Arial, "Microsoft YaHei", sans-serif';
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(cell.seatCode, x + cellWidth / 2, y + cellHeight / 2);
      }
    }
  }
  return canvas;
}

async function generateAssignmentSnapshot() {
  if (!state.layout) {
    toast("当前没有可生成的座位画布");
    return;
  }

  const filename = snapshotFilename();
  let saveSnapshot;
  try {
    saveSnapshot = await prepareBlobSaver(filename);
  } catch (error) {
    toast(error.name === "AbortError" ? "已取消保存" : error.message || "无法打开保存窗口");
    return;
  }

  try {
    const canvas = buildAssignmentSnapshotCanvas();
    const blob = await canvasToBlob(canvas);
    if (!blob) throw new Error("生成图片失败");
    await saveSnapshot(blob);
    toast("快照已生成");
  } catch (error) {
    toast(error.message || "生成快照失败");
  }
}

async function init() {
  try {
    const data = await api("/api/me");
    state.user = data.user;
    await enterAfterLogin();
  } catch {
    renderLogin();
  }
}

async function loadStatus() {
  const data = await api("/api/status");
  state.status = data;
}

function renderLogin() {
  app.innerHTML = h`
    <main class="login-page">
      <form class="login-card" id="loginForm">
        <h1>光启汇座席管理平台</h1>
        <p>请输入管理员账号密码。</p>
        <div class="field"><label>账号</label><input name="username" autocomplete="username" required></div>
        <div class="field"><label>密码</label><input name="password" type="password" autocomplete="current-password" required></div>
        <div class="field"><button class="primary" style="width:100%">登录</button></div>
        <p class="muted">为避免数据冲突，同一管理员账号仅限1人在线。若提示账号正在使用，请先沟通确认后再登录。</p>
        <p class="muted">客户经理专属账号最高30人同时在线。</p>
      </form>
    </main>`;
  document.getElementById("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = Object.fromEntries(form);
    const login = force => api("/api/login", {
      method: "POST",
      body: JSON.stringify({ ...credentials, force })
    });
    try {
      const data = await login(false);
      state.user = data.user;
      await enterAfterLogin();
    } catch (error) {
      if (error.status === 409 && error.data?.takeoverAvailable) {
        const takeover = confirm("账号可能未正常退出，是否强制接管？\n\n确认后，另一端正在使用的同账号会被踢下线。");
        if (!takeover) return;
        try {
          const data = await login(true);
          state.user = data.user;
          await enterAfterLogin();
          toast("已强制接管账号");
        } catch (takeoverError) {
          toast(takeoverError.message);
        }
        return;
      }
      toast(error.message);
    }
  });
}

function shell(content) {
  const viewer = isManagerViewer();
  app.innerHTML = h`
    <div class="app-shell">
      <header class="topbar">
        ${viewer ? `<div class="brand"><span>光启汇座席管理平台</span></div>` : `<button class="brand brand-button" id="brandHome" type="button"><span>光启汇座席管理平台</span></button>`}
        <div class="top-actions">
          <span class="muted">${esc(state.user.username)} · ${roleLabel()}</span>
          ${viewer ? "" : `<button id="homeBtn">首页</button>`}
          <button id="logoutBtn">退出</button>
        </div>
      </header>
      ${content}
    </div>`;
  if (!viewer) {
    document.getElementById("brandHome").onclick = goHomeSafely;
    document.getElementById("homeBtn").onclick = goHomeSafely;
  }
  document.getElementById("logoutBtn").onclick = async () => {
    await api("/api/logout", { method: "POST", body: "{}" });
    renderLogin();
  };
}

async function saveChairLayout() {
  await api("/api/layout", { method: "PUT", body: JSON.stringify({ ...state.layout, colors: state.colors }) });
  state.chairDirty = false;
  state.chairAutoSaveFailed = false;
}

async function autoSaveChairLayout() {
  if (state.view !== "chairs" || !state.chairDirty || state.chairAutoSaving) return;
  state.chairAutoSaving = true;
  try {
    await saveChairLayout();
  } catch (error) {
    if (!state.chairAutoSaveFailed) toast(error.message || "自动保存失败");
    state.chairAutoSaveFailed = true;
  } finally {
    state.chairAutoSaving = false;
  }
}

function changedCustomerRows() {
  if (state.view !== "import") return [];
  return [...document.querySelectorAll("tr[data-id]")].filter(row => {
    const customer = state.customers.find(item => String(item.id) === row.dataset.id);
    if (!customer) return false;
    return [...row.querySelectorAll("[data-edit]")].some(input => String(customer[input.dataset.edit] ?? "") !== input.value);
  });
}

async function saveChangedCustomerRows(rows) {
  let latestCustomers = state.customers;
  for (const row of rows) {
    const body = {};
    row.querySelectorAll("[data-edit]").forEach(input => body[input.dataset.edit] = input.value);
    const data = await api(`/api/customers/${row.dataset.id}`, { method: "PATCH", body: JSON.stringify(body) });
    latestCustomers = data.customers;
  }
  state.customers = latestCustomers;
}

async function goHomeSafely() {
  const customerRows = changedCustomerRows();
  const shouldSaveChair = state.view === "chairs" && state.chairDirty;
  if (shouldSaveChair || customerRows.length) {
    toast("正在保存，请稍等");
    try {
      if (shouldSaveChair) await saveChairLayout();
      if (customerRows.length) await saveChangedCustomerRows(customerRows);
      toast("已保存");
    } catch (error) {
      toast(error.message || "保存失败");
      return;
    }
  }
  state.view = "home";
  await loadStatus();
  render();
}

function render() {
  if (isManagerViewer() && state.view !== "managerDetail") {
    state.view = "managerDetail";
  }
  if (state.view === "home") renderHome();
  if (state.view === "chairs") renderChairEditor();
  if (state.view === "import") renderImport();
  if (state.view === "assign") renderAssign();
  if (state.view === "qr") renderQr();
  if (state.view === "managerDetail") renderManagerDetail();
}

function renderHome() {
  const canEditChairs = state.user.role === "super_admin";
  const status = state.status || {};
  const seatCount = status.seatCount || 0;
  const emptySeatCount = status.emptySeatCount || 0;
  const customerCount = status.customerCount || 0;
  const assignedCount = status.assignedCount || 0;
  const unassignedCount = status.unassignedCount ?? Math.max(0, customerCount - assignedCount);
  const checkedInCount = status.checkedInCount || 0;
  const seatingPercent = customerCount ? Math.round(assignedCount / customerCount * 100) : 0;
  const checkinPercent = customerCount ? Math.round(checkedInCount / customerCount * 100) : 0;
  const managerStats = status.managerStats || [];
  const progressBar = (label, value, total, percent, tone) => h`
    <div class="progress-block">
      <div class="progress-head"><span>${label}</span><b>${total ? `${value}/${total}` : "暂无数据"}</b></div>
      <div class="progress-track ${percent >= 100 && total ? "complete" : ""}">
        <div class="progress-fill ${tone}" style="width:${Math.min(100, percent)}%"></div>
      </div>
      <div class="progress-caption">${percent >= 100 && total ? "已完成" : `${percent}%`}</div>
    </div>`;
  shell(h`
    <main class="page">
      <section class="home-grid">
        <article class="module-card">
          <div><h2>摆椅子🔒</h2><p>设置 LED、A-J 椅子编号、过道和椅子颜色。</p></div>
          <button class="primary${canEditChairs ? "" : " locked-entry"}" data-open="chairs" ${canEditChairs ? "" : "disabled aria-disabled=\"true\" title=\"暂无权限\""}>进入</button>
        </article>
        <article class="module-card">
          <div><h2>导入客户名单</h2><p>下载模板、上传名单、比对变更、手动增删改，并查看签到状态。</p></div>
          <button class="primary" data-open="import">进入</button>
        </article>
        <article class="module-card">
          <div><h2>排座位</h2><p>按客户经理展开名单，把客户拖到椅子上，实时保存。</p></div>
          <button class="primary" data-open="assign">进入</button>
        </article>
      </section>
      <section class="tool-strip">
        <button data-open="qr">生成签到二维码</button>
          <a href="${withBasePath("/api/exports/signin.docx")}"><button>生成签到表</button></a>
      </section>
      <section class="home-dashboard">
        <article class="dashboard-card capacity-card">
          <div class="dashboard-title"><span>座席容量</span><small>${status.hasLayout ? "已摆椅子" : "待摆椅子"}</small></div>
          <div class="metric-pair">
            <div><b>${seatCount}</b><span>座位总数</span></div>
            <div><b>${emptySeatCount}</b><span>空座数量</span></div>
          </div>
        </article>
        <article class="dashboard-card">
          <div class="dashboard-title"><span>排座推进</span><small>${seatingPercent >= 100 && customerCount ? "完成" : "进行中"}</small></div>
          <div class="metric-row"><span>客户总数 <b>${customerCount}</b></span><span>已排座 <b>${assignedCount}</b></span><span>未排座 <b>${unassignedCount}</b></span></div>
          ${progressBar("排座进度", assignedCount, customerCount, seatingPercent, "seat-tone")}
        </article>
        <article class="dashboard-card">
          <div class="dashboard-title"><span>签到热力</span><small>${checkinPercent >= 100 && customerCount ? "完成" : "现场更新"}</small></div>
          <div class="big-metric"><b>${checkedInCount}</b><span>已签到人数</span></div>
          ${progressBar("签到进度", checkedInCount, customerCount, checkinPercent, "checkin-tone")}
        </article>
        <article class="dashboard-card manager-dashboard">
          <div class="dashboard-title"><span>按客户经理分类 <em class="title-hint">（点名字查看详情）</em></span><small>${managerStats.length} 位客户经理</small></div>
          <div class="manager-stat-head"><span>客户经理</span><span>客户数</span><span>已排座</span><span>已签到</span><span>签到率</span></div>
          <div class="manager-stat-list">
            ${managerStats.length ? managerStats.map(stat => h`
              <div class="manager-stat-row">
                <button class="manager-detail-link" data-manager-detail="${esc(stat.manager)}">${esc(stat.manager)}</button>
                <span>${stat.customerCount}</span>
                <span>${stat.assignedCount}</span>
                <span>${stat.checkedInCount}</span>
                <em>${stat.checkinRate}%</em>
              </div>`).join("") : `<div class="empty-dashboard">导入客户名单后展示完成度</div>`}
          </div>
        </article>
      </section>
    </main>`);

  document.querySelectorAll("[data-open]").forEach(button => {
    button.addEventListener("click", async () => {
      try {
        const target = button.dataset.open;
        if (target === "chairs") {
          if (state.user.role !== "super_admin") {
            toast("暂无权限");
            return;
          }
          if (state.status.hasLayout && !confirm("管理员已经摆好了椅子，确定要修改吗？")) return;
          state.chairPreview = false;
          await loadLayout();
        }
        if (target === "import") await loadCustomers();
        if (target === "assign") await loadAssignmentData();
        if (target === "qr") {
          await openQr();
          return;
        }
        state.view = target;
        render();
      } catch (error) {
        toast(error.message || "打开失败");
      }
    });
  });

  document.querySelectorAll("[data-manager-detail]").forEach(button => {
    button.onclick = async () => {
      state.selectedManagerDetail = button.dataset.managerDetail;
      await loadCustomers();
      state.view = "managerDetail";
      render();
    };
  });
}

function renderManagerDetail() {
  const managers = managerNames();
  if (!state.selectedManagerDetail || !managers.includes(state.selectedManagerDetail)) {
    state.selectedManagerDetail = managers[0] || "";
  }
  const manager = state.selectedManagerDetail;
  const rows = state.customers.filter(customer => customer.manager === manager);
  const viewer = isManagerViewer();
  shell(h`
    <main class="page manager-detail-page">
      <section class="panel manager-detail-panel">
        <div class="manager-detail-top">
          <h2>${esc(manager)}的客户排座和签到情况</h2>
          ${viewer ? "" : `<button id="backToHome" class="secondary">返回首页</button>`}
        </div>
        <div class="manager-detail-filter">
          <label>客户经理</label>
          <select id="managerDetailSelect">
            ${managers.map(name => `<option value="${esc(name)}" ${name === manager ? "selected" : ""}>${esc(name)}</option>`).join("")}
          </select>
        </div>
        <div class="manager-detail-table-wrap">
          <table class="manager-detail-table">
            <thead>
              <tr>
                <th>客户姓名</th>
                <th>是否排座</th>
                <th>是否签到</th>
                <th>签到时间</th>
              </tr>
            </thead>
            <tbody>
              ${rows.length ? rows.map(customer => h`
                <tr>
                  <td>${esc(customer.name)}</td>
                  <td><span class="status ${customer.seatCode ? "done" : ""}">${customer.seatCode ? `已排 ${esc(customer.seatCode)}` : "未排"}</span></td>
                  <td><span class="status ${customer.checkedInAt ? "done" : ""}">${customer.checkedInAt ? "已签到" : "未签到"}</span></td>
                  <td>${formatCheckinTime(customer.checkedInAt)}</td>
                </tr>`).join("") : `<tr><td colspan="4" class="empty-cell">暂无客户</td></tr>`}
            </tbody>
          </table>
        </div>
      </section>
    </main>`);
  document.getElementById("managerDetailSelect").onchange = event => {
    state.selectedManagerDetail = event.target.value;
    renderManagerDetail();
  };
  if (!viewer) document.getElementById("backToHome").onclick = goHomeSafely;
}

async function loadLayout() {
  const data = await api("/api/layout");
  state.layout = data.layout || {
    rows: 18,
    cols: 30,
    colors: { ...defaultColors },
    cells: []
  };
  state.colors = { ...defaultColors, ...(state.layout.colors || {}) };
  state.chairDirty = false;
}

function cellKey(row, col) {
  return `${row}-${col}`;
}

function nextSeatNumber(letter) {
  const limit = seatLetterLimit(letter);
  const used = new Set(state.layout.cells.filter(c => c.type === "chair" && c.letter === letter).map(c => c.seatNumber));
  for (let i = 1; i <= limit; i++) if (!used.has(i)) return i;
  return null;
}

function seatLetterLimit(letter) {
  return letter === "空" ? 100 : 30;
}

function chairStats() {
  const chairs = state.layout.cells.filter(cell => cell.type === "chair");
  const blankCount = chairs.filter(cell => cell.letter === "空").length;
  const letterCount = chairs.length - blankCount;
  return {
    letterCount,
    blankCount,
    totalCount: letterCount + blankCount
  };
}

function renderChairEditor() {
  const cells = new Map(state.layout.cells.map(cell => [cellKey(cell.row, cell.col), cell]));
  const stats = chairStats();
  const letterPanel = h`
    <h2>座位字母</h2>
    <div class="letters">
      ${letters.map(letter => {
        const count = state.layout.cells.filter(c => c.type === "chair" && c.letter === letter).length;
        const limit = seatLetterLimit(letter);
        return h`<button class="letter-card ${state.activeLetter === letter ? "active" : ""}" data-letter="${letter}">
          <b style="color:${state.colors[letter]}">${letter}</b>
          <span>${count}/${limit}</span>
          <input class="color-input" type="color" value="${state.colors[letter]}" data-color="${letter}">
        </button>`;
      }).join("")}
    </div>
    <div class="notice">选中字母后，点哪个空格，哪个空格就生成下一个编号。A-J 每个最多 30 个椅子，“空”最多 100 个。</div>`;
  const aislePanel = h`
    <h2>过道刷</h2>
    <div class="brush-guide aisle-guide">
      <div class="guide-icon">道</div>
      <h3>点击格子生成过道</h3>
      <p>适合画横向、竖向过道，也可以连续点击多个格子形成一整条通道。</p>
      <div class="aisle-preview"><span>道</span><span>道</span><span>道</span><span>道</span></div>
    </div>
    <div class="notice">过道只是视觉分隔，不会成为可排客户的座位。</div>`;
  const erasePanel = h`
    <h2>橡皮擦</h2>
    <div class="brush-guide erase-guide">
      <div class="guide-icon">清</div>
      <h3>点击格子清除内容</h3>
      <p>可以把座位或过道恢复为空白格，用来修正画错的位置。</p>
      <div class="eraser-preview"><span>A8</span><b></b><span>空白</span></div>
    </div>
    <div class="notice">清除后需要点击“保存布局并返回首页”，排座位页面才会使用最新布局。</div>`;
  shell(h`
    <section class="workspace ${state.chairPreview ? "chair-preview" : ""}">
      <aside class="side">
        <h2>编辑模式</h2>
        <div class="mode-row">
          <button class="${state.chairBrush === "chair" ? "active" : ""}" data-brush="chair">座位刷</button>
          <button class="${state.chairBrush === "aisle" ? "active" : ""}" data-brush="aisle">过道刷</button>
          <button class="${state.chairBrush === "erase" ? "active" : ""}" data-brush="erase">橡皮擦</button>
        </div>
        ${state.chairBrush === "chair" ? letterPanel : ""}
        ${state.chairBrush === "aisle" ? aislePanel : ""}
        ${state.chairBrush === "erase" ? erasePanel : ""}
      </aside>
      <main class="chair-canvas-shell">
        <button class="preview-toggle" id="toggleChairPreview">${state.chairPreview ? "退出预览" : "全局预览"}</button>
        <div class="chair-stage">
          <div class="chair-stats" aria-label="摆椅子统计">
            <div>贴字母椅子：<b>${stats.letterCount}</b></div>
            <div>空座：<b>${stats.blankCount}</b></div>
            <div>合计：<b>${stats.totalCount}</b></div>
          </div>
          <div class="fixed-led">LED</div>
          <div class="grid-editor">
            ${Array.from({ length: state.layout.rows * state.layout.cols }, (_, index) => {
              const row = Math.floor(index / state.layout.cols) + 1;
              const col = index % state.layout.cols + 1;
              const cell = cells.get(cellKey(row, col));
              if (!cell) return `<div class="cell blank" data-row="${row}" data-col="${col}"></div>`;
              if (cell.type === "aisle") return `<div class="cell aisle" data-row="${row}" data-col="${col}">道</div>`;
              return `<div class="cell chair" style="color:${cell.color}" data-row="${row}" data-col="${col}">${cell.seatCode}</div>`;
            }).join("")}
          </div>
        </div>
      </main>
      <aside class="right-panel">
        <h2>保存</h2>
        <button class="primary" id="saveLayout">保存布局并返回首页</button>
        <div class="notice">保存后，排座位页面会使用这张最新椅子图。</div>
      </aside>
    </section>`);

  document.getElementById("toggleChairPreview").onclick = () => {
    state.chairPreview = !state.chairPreview;
    renderChairEditor();
  };
  document.querySelectorAll("[data-brush]").forEach(button => button.onclick = () => {
    state.chairBrush = button.dataset.brush;
    renderChairEditor();
  });
  document.querySelectorAll("[data-letter]").forEach(button => button.onclick = event => {
    if (event.target.matches("input")) return;
    state.activeLetter = button.dataset.letter;
    state.chairBrush = "chair";
    renderChairEditor();
  });
  document.querySelectorAll("[data-color]").forEach(input => input.onchange = () => {
    state.colors[input.dataset.color] = input.value;
    for (const cell of state.layout.cells) {
      if (cell.letter === input.dataset.color) cell.color = input.value;
    }
    state.chairDirty = true;
    renderChairEditor();
  });
  document.querySelectorAll(".grid-editor .cell").forEach(cellEl => cellEl.onclick = () => {
    if (state.chairPreview) return;
    const row = Number(cellEl.dataset.row);
    const col = Number(cellEl.dataset.col);
    state.layout.cells = state.layout.cells.filter(cell => !(cell.row === row && cell.col === col));
    if (state.chairBrush === "chair") {
      const number = nextSeatNumber(state.activeLetter);
      if (!number) {
        toast(`${state.activeLetter} 最多只能摆 ${seatLetterLimit(state.activeLetter)} 个椅子`);
        return;
      }
      state.layout.cells.push({
        type: "chair",
        row,
        col,
        letter: state.activeLetter,
        seatNumber: number,
        seatCode: `${state.activeLetter}${number}`,
        color: state.colors[state.activeLetter]
      });
    }
    if (state.chairBrush === "aisle") state.layout.cells.push({ type: "aisle", row, col });
    state.chairDirty = true;
    renderChairEditor();
  });
  document.getElementById("saveLayout").onclick = async () => {
    await saveChairLayout();
    toast("椅子布局已保存");
    state.view = "home";
    await loadStatus();
    render();
  };
}

async function loadCustomers() {
  const data = await api("/api/customers");
  state.customers = data.customers;
}

function renderImport() {
  const query = (document.getElementById("customerSearch")?.value || "").trim();
  const duplicateInfo = customerDuplicateInfo(state.customers);
  const rows = state.customers.filter(c => !query || `${c.name}${c.phoneTail}${c.manager}`.includes(query));
  shell(h`
    <main class="page">
      <section class="import-layout">
        <div class="panel">
          <h2>导入客户名单</h2>
          <a href="${withBasePath("/api/customers/template")}"><button>下载 CSV 模板</button></a>
          <div class="notice">客户经理代报名时，请填写客户本人手机尾号后四位，勿填客户经理手机号。</div>
          <input id="uploadFile" type="file" accept=".csv,.xlsx">
          <button class="primary" id="previewUpload" style="margin-top:10px;width:100%">上传并比对</button>
          <div id="previewBox"></div>
          <h2 style="margin-top:18px">手动新增</h2>
          <input id="newName" placeholder="客户姓名" maxlength="6" style="margin-bottom:8px">
          <input id="newPhone" placeholder="手机尾号后四位" maxlength="4" style="margin-bottom:8px">
          <input id="newManager" placeholder="客户经理名字" maxlength="4" style="margin-bottom:8px">
          <button id="addCustomer">新增客户</button>
        </div>
        <div class="panel">
          <div style="display:flex;gap:8px;align-items:center;justify-content:space-between">
            <h2>客户名单 ${duplicateInfo.extraCount ? `<span class="duplicate-badge">（有${duplicateInfo.extraCount}个重复客户，请检查）</span>` : ""}</h2>
            <a href="${withBasePath("/api/exports/checkins.csv")}"><button>导出签到情况</button></a>
          </div>
          <input id="customerSearch" placeholder="搜索姓名、尾号、客户经理" value="${esc(query)}">
          <table class="import-customer-table">
            <colgroup>
              <col class="col-index">
              <col class="col-name">
              <col class="col-phone">
              <col class="col-manager">
              <col class="col-checkin">
              <col class="col-seat">
              <col class="col-action">
            </colgroup>
            <thead><tr><th>序号</th><th>客户姓名</th><th>尾号</th><th>客户经理</th><th>签到</th><th>座位</th><th>操作</th></tr></thead>
            <tbody>
              ${rows.map((c, index) => h`<tr data-id="${c.id}" class="${duplicateInfo.duplicateIds.has(String(c.id)) ? "duplicate-customer-row" : ""}">
                <td class="row-index">${esc(c.sortOrder || index + 1)}</td>
                <td><input data-edit="name" value="${esc(c.name)}" maxlength="6" title="${esc(c.name)}"></td>
                <td><input data-edit="phoneTail" value="${esc(c.phoneTail)}" maxlength="4"></td>
                <td><input data-edit="manager" value="${esc(c.manager)}" maxlength="4" title="${esc(c.manager)}"></td>
                <td><span class="status ${c.checkedInAt ? "done" : ""}">${c.checkedInAt ? "已签到" : "未签到"}</span></td>
                <td>${esc(c.seatCode || "未排")}</td>
                <td class="table-actions"><button data-save="${c.id}">保存</button><button class="danger" data-delete="${c.id}">删除</button></td>
              </tr>`).join("")}
            </tbody>
          </table>
        </div>
      </section>
    </main>`);

  document.getElementById("customerSearch").oninput = renderImport;
  document.getElementById("previewUpload").onclick = previewUpload;
  document.getElementById("addCustomer").onclick = addCustomer;
  document.querySelectorAll("[data-save]").forEach(button => button.onclick = () => saveCustomer(button.dataset.save));
  document.querySelectorAll("[data-delete]").forEach(button => button.onclick = () => deleteCustomer(button.dataset.delete));
}

async function readFilePayload(file) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return { filename: file.name, base64: btoa(binary) };
}

async function previewUpload() {
  const file = document.getElementById("uploadFile").files[0];
  if (!file) {
    toast("请选择文件");
    return;
  }
  try {
    const payload = await readFilePayload(file);
    const result = await api("/api/customers/preview", { method: "POST", body: JSON.stringify(payload) });
    state.importPreview = result.customers;
    const c = result.comparison;
    const duplicateInfo = customerDuplicateInfo(result.customers);
    const largeRemoval = c.removed.length > 10;
    const box = document.getElementById("previewBox");
    box.innerHTML = h`<div class="notice">
      <div>${c.previousTime ? `对比上次上传的名单（${c.previousTime}），` : "首次上传，"}</div>
      ${c.unchanged
        ? `<div>本次上传与上次名单一致。</div>`
        : `<div>本次上传新增了${c.added.length}个客户名单：${c.added.map(x => esc(x.name)).join("、") || "无"}。</div>
          <div class="import-removed-line">删除了${c.removed.length}个客户名单：${c.removed.map(x => esc(x.name)).join("、") || "无"}。</div>`}
      ${duplicateInfo.extraCount ? `<div class="duplicate-preview-alert">本次上传有${duplicateInfo.extraCount}个重复客户，请检查。</div>` : ""}
      ${largeRemoval ? `<label class="import-risk-confirm"><input id="largeRemovalConfirm" type="checkbox"> 本次删除超过10个客户，我已核对删除名单无误</label>` : ""}
      请确认。
      <div style="margin-top:10px"><button class="primary" id="commitImport">确认更新本次数据</button></div>
    </div>`;
    document.getElementById("commitImport").onclick = async () => {
      try {
        if (largeRemoval && !document.getElementById("largeRemovalConfirm")?.checked) {
          toast("删除超过10个客户，请先勾选确认");
          return;
        }
        if (largeRemoval && !confirm(`本次上传将删除 ${c.removed.length} 个客户名单，确认继续更新吗？`)) return;
        await api("/api/customers/commit", { method: "POST", body: JSON.stringify({ customers: state.importPreview }) });
        await loadCustomers();
        state.importPreview = null;
        toast(`名单已更新，共${state.customers.length}人`);
        renderImport();
      } catch (error) {
        toast(error.message);
      }
    };
  } catch (error) {
    toast(error.message);
  }
}

async function addCustomer() {
  try {
    const data = await api("/api/customers", {
      method: "POST",
      body: JSON.stringify({
        name: document.getElementById("newName").value,
        phoneTail: document.getElementById("newPhone").value,
        manager: document.getElementById("newManager").value
      })
    });
    state.customers = data.customers;
    renderImport();
  } catch (error) {
    toast(error.message);
  }
}

async function saveCustomer(id) {
  const row = document.querySelector(`tr[data-id="${id}"]`);
  const body = {};
  row.querySelectorAll("[data-edit]").forEach(input => body[input.dataset.edit] = input.value);
  try {
    const data = await api(`/api/customers/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    state.customers = data.customers;
    toast("已保存");
    renderImport();
  } catch (error) {
    toast(error.message);
  }
}

async function deleteCustomer(id) {
  if (!confirm("确定删除这个客户吗？")) return;
  const data = await api(`/api/customers/${id}`, { method: "DELETE" });
  state.customers = data.customers;
  renderImport();
}

async function loadAssignmentData() {
  const data = await api("/api/assignments");
  state.layout = data.layout;
  state.customers = data.customers;
  state.colors = { ...defaultColors, ...(data.layout?.colors || {}) };
  if (!state.selectedManager) {
    const first = [...new Set(state.customers.map(c => c.manager))][0];
    state.selectedManager = first || null;
  }
}

function renderAssign() {
  if (!state.layout) {
    shell(`<main class="page"><div class="notice">请先让 adminA 进入“摆椅子”创建布局。</div></main>`);
    return;
  }
  const managers = [...new Set(state.customers.map(c => c.manager))];
  const cells = new Map(state.layout.cells.map(c => [cellKey(c.row, c.col), c]));
  const assignedBySeat = new Map(state.customers.filter(c => c.seatCode).map(c => [c.seatCode, c]));
  const chairCells = state.layout.cells.filter(c => c.type === "chair");
  const totalCustomers = state.customers.length;
  const assignedCount = state.customers.filter(c => c.seatCode).length;
  const unassignedCustomers = state.customers.filter(c => !c.seatCode);
  const emptySeatCount = chairCells.filter(c => !assignedBySeat.has(c.seatCode)).length;
  const isUnassignedView = state.selectedManager === UNASSIGNED_VIEW;
  const selectedCustomers = isUnassignedView ? unassignedCustomers : state.customers.filter(c => c.manager === state.selectedManager);
  const panelCustomers = selectedCustomers.filter(c => {
    if (!isUnassignedView && state.managerFilter === "assigned" && !c.seatCode) return false;
    if (!isUnassignedView && state.managerFilter === "unassigned" && c.seatCode) return false;
    if (state.managerSearch && !c.name.includes(state.managerSearch)) return false;
    return true;
  });
  const panelTitle = isUnassignedView ? `未排座 · ${unassignedCustomers.length}人` : `${esc(state.selectedManager)} · ${selectedCustomers.length}人`;
  const panelAssignedCount = selectedCustomers.filter(c => c.seatCode).length;
  const panelUnassignedCount = selectedCustomers.length - panelAssignedCount;
  const panelStats = isUnassignedView
    ? [`空座 ${emptySeatCount} 个`, `未排 ${unassignedCustomers.length} 人`]
    : [`未排座 ${panelUnassignedCount} 人`, `已排座 ${panelAssignedCount} 人`];
  shell(h`
    <section class="workspace assign">
      <aside class="manager-rail">
        ${managers.map(manager => `<button class="manager-pill ${manager === state.selectedManager ? "active" : ""}" title="${esc(manager)}" data-manager="${esc(manager)}">${esc(manager[0] || "?")}</button>`).join("")}
        <div class="manager-rail-spacer"></div>
        <button class="manager-pill unassigned-pill ${isUnassignedView ? "active" : ""}" title="未排座客户" data-manager="${UNASSIGNED_VIEW}">未</button>
      </aside>
      <main class="assign-canvas" id="assignCanvas">
        <div class="assign-toolbar">
          <button id="zoomOut">-</button><button id="zoomIn">+</button><button id="resetView">居中</button><span class="status">已保存</span><button id="snapshotAssign" class="snapshot-button">生成快照</button>
        </div>
        ${state.selectedManager ? h`<div class="floating-panel">
          <h2>${panelTitle}</h2>
          <div class="panel-stats">${panelStats.map(item => `<span>${item}</span>`).join("")}</div>
          <input id="managerSearch" placeholder="搜索客户" value="${esc(state.managerSearch)}">
          ${isUnassignedView ? "" : `<div class="mode-row" style="grid-template-columns:repeat(3,1fr);margin-top:8px">
            <button data-filter="all" class="${state.managerFilter === "all" ? "active" : ""}">全部</button>
            <button data-filter="unassigned" class="${state.managerFilter === "unassigned" ? "active" : ""}">未排</button>
            <button data-filter="assigned" class="${state.managerFilter === "assigned" ? "active" : ""}">已排</button>
          </div>`}
          ${panelCustomers.map(c => h`<div class="customer-row ${c.seatCode ? "done" : ""}" draggable="true" data-customer="${c.id}">
            <span>${esc(c.name)}</span><span class="status ${c.seatCode ? "done" : ""}">${c.seatCode ? "已排座" : "未排座"}</span>
          </div>`).join("")}
        </div>` : ""}
        <div class="seat-map" id="seatMap" style="transform:translate(${state.pan.x}px,${state.pan.y}px) scale(${state.zoom})">
          <div class="fixed-led">LED</div>
          <div class="seat-summary">客户 ${totalCustomers} 人 · 已排座 ${assignedCount} 人 · 未排座 ${unassignedCustomers.length} 人 · 空座 ${emptySeatCount} 个</div>
          <div class="seat-guide ${state.assignGuideCollapsed ? "collapsed" : ""}">
            ${state.assignGuideCollapsed
              ? `<button id="toggleAssignGuide">操作说明</button>`
              : `<div class="seat-guide-items">
                  <span><b>排座</b> 长按客户姓名，拖到座位牌号</span>
                  <span><b>取消排座</b> 右键双击座位上的客户姓名</span>
                  <span><b>快速换座</b> 将已排客户拖到新的座位牌号</span>
                </div>
                <button id="toggleAssignGuide">收起</button>`}
          </div>
          <div class="seat-grid" style="grid-template-columns:repeat(${state.layout.cols},58px);grid-template-rows:repeat(${state.layout.rows},40px)">
            ${Array.from({ length: state.layout.rows * state.layout.cols }, (_, index) => {
              const row = Math.floor(index / state.layout.cols) + 1;
              const col = index % state.layout.cols + 1;
              const cell = cells.get(cellKey(row, col));
              if (!cell) return `<div></div>`;
              if (cell.type === "aisle") return `<div class="assign-aisle">道</div>`;
              const customer = assignedBySeat.get(cell.seatCode);
              const color = cell.color || state.colors[cell.letter] || "#2563eb";
              const hit = customer && customer.manager === state.selectedManager;
              const emptyHit = isUnassignedView && !customer;
              const dim = state.selectedManager && ((customer && !hit) || (isUnassignedView && customer));
              return `<div class="assign-seat ${customer ? "occupied" : ""} ${hit ? "manager-hit" : ""} ${emptyHit ? "empty-hit" : ""} ${dim ? "dimmed" : ""}"
                style="color:${customer ? "#111827" : color};border-color:${color}"
                data-seat-code="${cell.seatCode}"
                data-seat="${cell.seatCode}">
                ${customer
                  ? `<span class="seat-code-mini" style="color:${color}">${esc(cell.seatCode)}</span><span class="seat-name">${esc(customer.name)}</span>`
                  : esc(cell.seatCode)}
              </div>`;
            }).join("")}
          </div>
        </div>
      </main>
    </section>`);

  document.querySelectorAll("[data-manager]").forEach(button => button.onclick = () => {
    const nextManager = state.selectedManager === button.dataset.manager ? null : button.dataset.manager;
    state.selectedManager = nextManager;
    if (nextManager === UNASSIGNED_VIEW) state.managerFilter = "all";
    state.managerSearch = "";
    renderAssign();
  });
  document.querySelectorAll("[data-filter]").forEach(button => button.onclick = () => {
    state.managerFilter = button.dataset.filter;
    renderAssign();
  });
  document.getElementById("managerSearch")?.addEventListener("input", event => {
    state.managerSearch = event.target.value;
    renderAssign();
  });
  document.querySelectorAll("[data-customer]").forEach(row => {
    row.addEventListener("dragstart", event => event.dataTransfer.setData("text/customer-id", row.dataset.customer));
  });
  document.getElementById("toggleAssignGuide")?.addEventListener("click", () => {
    state.assignGuideCollapsed = !state.assignGuideCollapsed;
    localStorage.setItem("assignGuideCollapsed", state.assignGuideCollapsed ? "1" : "0");
    renderAssign();
  });
  let lastRightClick = { seat: null, time: 0 };
  async function removeSeatCustomer(seatCode) {
    const customer = assignedBySeat.get(seatCode);
    if (!customer || !confirm(`移除 ${customer.name} 的座位吗？`)) return;
    const data = await api(`/api/assignments/${customer.id}`, { method: "DELETE" });
    state.customers = data.customers;
    renderAssign();
  }
  document.querySelectorAll("[data-seat]").forEach(seat => {
    seat.addEventListener("dragover", event => event.preventDefault());
    seat.addEventListener("drop", async event => {
      event.preventDefault();
      const customerId = event.dataTransfer.getData("text/customer-id");
      if (!customerId) return;
      try {
        const data = await api("/api/assignments", { method: "POST", body: JSON.stringify({ customerId, seatCode: seat.dataset.seat }) });
        state.customers = data.customers;
        toast("已自动保存");
        renderAssign();
      } catch (error) {
        toast(error.message);
      }
    });
    seat.addEventListener("dblclick", async () => {
      await removeSeatCustomer(seat.dataset.seat);
    });
    seat.addEventListener("contextmenu", async event => {
      if (!assignedBySeat.has(seat.dataset.seat)) return;
      event.preventDefault();
      const now = Date.now();
      const isFastRepeat = lastRightClick.seat === seat.dataset.seat && now - lastRightClick.time < 520;
      lastRightClick = { seat: seat.dataset.seat, time: now };
      if (isFastRepeat) {
        lastRightClick = { seat: null, time: 0 };
        await removeSeatCustomer(seat.dataset.seat);
      }
    });
  });
  document.getElementById("zoomIn").onclick = () => { state.zoom = Math.min(1.8, state.zoom + .1); renderAssign(); };
  document.getElementById("zoomOut").onclick = () => { state.zoom = Math.max(.35, state.zoom - .1); renderAssign(); };
  document.getElementById("resetView").onclick = centerAssignCanvas;
  document.getElementById("snapshotAssign").onclick = generateAssignmentSnapshot;
  enablePan();
}

function applyAssignTransform() {
  const map = document.getElementById("seatMap");
  if (map) map.style.transform = `translate(${state.pan.x}px,${state.pan.y}px) scale(${state.zoom})`;
}

function centerAssignCanvas() {
  const canvas = document.getElementById("assignCanvas");
  const map = document.getElementById("seatMap");
  if (!canvas || !map) return;

  const contentWidth = map.offsetWidth || map.scrollWidth;
  const contentHeight = map.offsetHeight || map.scrollHeight;
  if (!contentWidth || !contentHeight) return;

  const horizontalPadding = 96;
  const topPadding = 92;
  const bottomPadding = 70;
  const availableWidth = Math.max(280, canvas.clientWidth - horizontalPadding * 2);
  const availableHeight = Math.max(220, canvas.clientHeight - topPadding - bottomPadding);
  const fitZoom = Math.min(availableWidth / contentWidth, availableHeight / contentHeight);

  state.zoom = Math.max(.35, Math.min(1.15, fitZoom));
  state.pan = {
    x: -(contentWidth * state.zoom) / 2,
    y: -(contentHeight * state.zoom) / 2 + (topPadding - bottomPadding) / 2
  };
  applyAssignTransform();
}

function enablePan() {
  if (state.panCleanup) state.panCleanup();
  const canvas = document.getElementById("assignCanvas");
  const longPressMs = 220;
  let panning = false;
  let panTimer = null;
  let start = null;
  let pointer = null;

  function stopPan() {
    clearTimeout(panTimer);
    panTimer = null;
    panning = false;
    start = null;
    pointer = null;
    canvas.classList.remove("is-panning");
  }

  const onMouseDown = event => {
    if (event.button !== 0) return;
    if (event.target.closest(".floating-panel") || event.target.closest(".assign-toolbar") || event.target.closest(".seat-guide")) return;
    pointer = { x: event.clientX, y: event.clientY };
    start = null;
    clearTimeout(panTimer);
    panTimer = setTimeout(() => {
      start = { x: pointer.x, y: pointer.y, pan: { ...state.pan } };
      panning = true;
      canvas.classList.add("is-panning");
    }, longPressMs);
  };
  const onMouseMove = event => {
    if (!pointer && !start) return;
    if (!panning || !start) {
      pointer = { x: event.clientX, y: event.clientY };
      return;
    }
    state.pan = { x: start.pan.x + event.clientX - start.x, y: start.pan.y + event.clientY - start.y };
    applyAssignTransform();
    event.preventDefault();
  };
  canvas.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", stopPan);
  window.addEventListener("mouseleave", stopPan);
  state.panCleanup = () => {
    canvas.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", stopPan);
    window.removeEventListener("mouseleave", stopPan);
  };
}

async function openQr() {
  state.view = "qr";
  state.checkinUrl = FIXED_CHECKIN_URL;
  renderQr();
}

function renderQr() {
  const checkinUrl = FIXED_CHECKIN_URL;
  const qrSrc = withBasePath("/assets/checkin-qr.png");
  shell(h`
    <main class="page">
      <section class="qr-area">
        <div class="qr-box"><img src="${qrSrc}" width="420" height="420" alt="签到二维码"></div>
        <div class="panel">
          <h2>生成签到二维码</h2>
          <p class="muted">这是固定二维码。客户座位变化时，二维码不用重新生成，扫码页会读取最新数据库。</p>
          <div class="notice">二维码已固定为正式签到链接，不支持修改；扫码页会读取服务器最新数据。</div>
          <div class="field"><label>签到链接</label><div class="locked-link">${esc(checkinUrl)}</div></div>
          <button id="copyCheckinUrl">复制链接</button>
          <a href="${qrSrc}" target="_blank"><button>打开二维码图片</button></a>
        </div>
      </section>
    </main>`);
  document.getElementById("copyCheckinUrl").onclick = () => {
    navigator.clipboard.writeText(checkinUrl).then(() => toast("已复制"));
  };
}

init();
