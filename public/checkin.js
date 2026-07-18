const app = document.getElementById("checkinApp");
const APP_BASE_PATH = (() => {
  const marker = "/whereismyseat";
  return location.pathname === marker || location.pathname.startsWith(`${marker}/`) ? marker : "";
})();
let selected = null;

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

async function api(url, options = {}) {
  const requestUrl = /^https?:\/\//.test(url) ? url : `${APP_BASE_PATH}${url.startsWith("/") ? url : `/${url}`}`;
  const response = await fetch(requestUrl, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

function renderSearch(message = "", messageType = "") {
  app.innerHTML = `
    <section class="card">
      <h1>现场签到·光启汇南京站</h1>
      <p>请输入报名手机尾号后4位</p>
      <input id="phoneTail" inputmode="numeric" maxlength="4" placeholder="例如 1234">
      <button id="searchPhone">查询座位</button>
      <button class="secondary" id="showName">手机号不确定，按姓名查询</button>
      ${message ? `<div class="notice ${messageType}" style="margin-top:12px">${esc(message)}</div>` : ""}
    </section>`;
  document.getElementById("searchPhone").onclick = async () => {
    const tail = document.getElementById("phoneTail").value.trim();
    if (!/^\d{4}$/.test(tail)) {
      renderSearch("请输入4位数字。", "error");
      return;
    }
    await search({ phoneTail: tail });
  };
  document.getElementById("showName").onclick = () => renderNameSearch();
}

function renderNameSearch(message = "", messageType = "") {
  app.innerHTML = `
    <section class="card">
      <h1>姓名查询</h1>
      <p>如果报名手机号不确定，可以输入姓名查找。</p>
      <input id="name" placeholder="请输入姓名">
      <button id="searchName">查询</button>
      <button class="secondary" id="back">返回手机号查询</button>
      ${message ? `<div class="notice ${messageType}" style="margin-top:12px">${esc(message)}</div>` : ""}
    </section>`;
  document.getElementById("searchName").onclick = async () => {
    const name = document.getElementById("name").value.trim();
    if (!name) {
      renderNameSearch("请输入姓名。", "error");
      return;
    }
    await search({ name });
  };
  document.getElementById("back").onclick = () => renderSearch();
}

async function search(query) {
  try {
    const params = new URLSearchParams(query);
    const data = await api(`/api/checkin/search?${params}`);
    if (data.results.length === 0) {
      if (query.phoneTail) renderNameSearch("未查询到座位，请输入姓名，或联系现场工作人员。", "error");
      else renderNameSearch("仍未找到，请联系现场工作人员。", "error");
      return;
    }
    if (data.results.length === 1) {
      selected = data.results[0];
      renderDetail();
      return;
    }
    renderCandidates(data.results);
  } catch (error) {
    renderSearch(error.message, "error");
  }
}

function renderCandidates(results) {
  app.innerHTML = `
    <section class="card">
      <h1>请选择你的信息</h1>
      <p>同一个手机尾号或姓名匹配到多人，请选择自己。</p>
      ${results.map(result => `
        <button class="candidate" data-id="${result.id}">
          <span>${esc(result.name)} - ${esc(result.manager)}</span>
          <span>${esc(result.phoneTail)}</span>
        </button>
      `).join("")}
      <button class="secondary" id="back">重新查询</button>
    </section>`;
  document.querySelectorAll("[data-id]").forEach(button => button.onclick = () => {
    selected = results.find(result => String(result.id) === button.dataset.id);
    renderDetail();
  });
  document.getElementById("back").onclick = () => renderSearch();
}

function renderDetail() {
  const seatText = selected.seatCode || "未排座";
  app.innerHTML = `
    <section class="card">
      <h1>签到信息</h1>
      <div class="seat-card" style="background:${esc(selected.seatColor || "#64748b")}">${esc(seatText)}</div>
      <div class="meta">
        <div><span>客户姓名</span><b>${esc(selected.name)}</b></div>
        <div><span>客户经理</span><b>${esc(selected.manager)}</b></div>
      </div>
      ${selected.checkedInAt ? `<div class="notice ok">您已完成签到，请向现场工作人员出示此页面。</div>` : `<button id="confirm">确认签到</button>`}
      <button class="secondary" id="back">重新查询</button>
    </section>`;
  document.getElementById("back").onclick = () => renderSearch();
  const confirm = document.getElementById("confirm");
  if (confirm) confirm.onclick = async () => {
    const data = await api(`/api/checkin/${selected.id}`, { method: "POST", body: "{}" });
    selected.checkedInAt = data.checkedInAt;
    renderDetail();
  };
}

renderSearch();
