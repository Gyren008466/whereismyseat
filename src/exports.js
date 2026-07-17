const fs = require("node:fs");
const path = require("node:path");
const { csvEscape, formatBeijingDateTime } = require("./utils");

function seatSortValue(seatCode) {
  const match = /^([A-J])(\d{1,2})$/.exec(seatCode || "");
  if (!match) return 999999;
  return (match[1].charCodeAt(0) - 65) * 100 + Number(match[2]);
}

function checkinCsv(customers) {
  const rows = [["客户姓名", "手机尾号后四位数", "客户经理名字", "座位号", "签到状态", "签到时间"]];
  for (const customer of customers) {
    rows.push([
      customer.name,
      customer.phoneTail,
      customer.manager,
      customer.seatCode || "",
      customer.checkedInAt ? "已签到" : "未签到",
      formatBeijingDateTime(customer.checkedInAt)
    ]);
  }
  return Buffer.from("\uFEFF" + rows.map(row => row.map(csvEscape).join(",")).join("\r\n"), "utf8");
}

function tryRequireDocx() {
  try {
    return require("docx");
  } catch (error) {
    const bundled = "C:\\Users\\admin\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\node\\node_modules\\docx\\dist\\index.cjs";
    if (fs.existsSync(bundled)) return require(bundled);
    return null;
  }
}

async function signInDoc(customers) {
  const assigned = customers
    .filter(customer => customer.seatCode)
    .sort((a, b) => seatSortValue(a.seatCode) - seatSortValue(b.seatCode));

  const docx = tryRequireDocx();
  if (!docx) return htmlDocFallback(assigned);

  const {
    Document,
    Packer,
    Paragraph,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType
  } = docx;

  const cell = (text, bold = false) => new TableCell({
    children: [new Paragraph({ children: [new TextRun({ text: text || "", bold })] })],
    margins: { top: 100, bottom: 100, left: 120, right: 120 }
  });

  const rows = [
    new TableRow({ children: ["座位号", "客户姓名", "客户经理", "签到"].map(value => cell(value, true)) }),
    ...assigned.map(customer => new TableRow({
      children: [
        cell(customer.seatCode),
        cell(customer.name),
        cell(customer.manager),
        cell("")
      ]
    }))
  ];

  const doc = new Document({
    sections: [{
      properties: {},
      children: [
        new Paragraph({
          children: [new TextRun({ text: "活动签到表", bold: true, size: 32 })],
          spacing: { after: 240 }
        }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows
        })
      ]
    }]
  });

  return {
    filename: "签到表.docx",
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: await Packer.toBuffer(doc)
  };
}

function htmlDocFallback(customers) {
  const body = customers.map(customer => `
    <tr>
      <td>${escapeHtml(customer.seatCode || "")}</td>
      <td>${escapeHtml(customer.name || "")}</td>
      <td>${escapeHtml(customer.manager || "")}</td>
      <td></td>
    </tr>
  `).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{font-family:"Microsoft YaHei",Arial,sans-serif}
    table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #333;padding:8px;text-align:left}
    h1{text-align:center}
  </style></head><body><h1>活动签到表</h1><table><thead><tr><th>座位号</th><th>客户姓名</th><th>客户经理</th><th>签到</th></tr></thead><tbody>${body}</tbody></table></body></html>`;
  return {
    filename: "签到表.doc",
    contentType: "application/msword; charset=utf-8",
    buffer: Buffer.from(html, "utf8")
  };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

module.exports = {
  checkinCsv,
  signInDoc
};
