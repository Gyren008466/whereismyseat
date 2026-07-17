const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const REQUIRED_HEADERS = ["客户姓名", "手机尾号后四位数（切勿上传完整手机号）", "客户经理名字"];

function parseCsvLine(line) {
  const cells = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') {
        value += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        value += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      cells.push(value.trim());
      value = "";
    } else {
      value += char;
    }
  }
  cells.push(value.trim());
  return cells;
}

function parseCsv(text) {
  const clean = String(text || "").replace(/^\uFEFF/, "");
  const lines = clean.split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) throw new Error("文件为空");
  const headers = parseCsvLine(lines[0]);
  for (const header of REQUIRED_HEADERS) {
    if (!headers.includes(header)) throw new Error(`缺少表头：${header}`);
  }
  return lines.slice(1).map(line => {
    const row = parseCsvLine(line);
    const get = header => row[headers.indexOf(header)] || "";
    return {
      name: get("客户姓名"),
      phoneTail: get("手机尾号后四位数（切勿上传完整手机号）"),
      manager: get("客户经理名字")
    };
  }).filter(row => row.name || row.phoneTail || row.manager);
}

function parseXlsx(base64) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-xlsx-"));
  const input = path.join(tmpDir, "input.xlsx");
  const script = path.join(tmpDir, "parse_xlsx.py");
  fs.writeFileSync(input, Buffer.from(base64, "base64"));
  fs.writeFileSync(script, `
import json, sys
from openpyxl import load_workbook
headers_required = ["客户姓名", "手机尾号后四位数（切勿上传完整手机号）", "客户经理名字"]
wb = load_workbook(sys.argv[1], data_only=True)
ws = wb.active
rows = list(ws.iter_rows(values_only=True))
if not rows:
    raise SystemExit("文件为空")
headers = [str(v).strip() if v is not None else "" for v in rows[0]]
for h in headers_required:
    if h not in headers:
        raise SystemExit("缺少表头：" + h)
def cell(row, header):
    value = row[headers.index(header)] if headers.index(header) < len(row) else ""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()
out = []
for row in rows[1:]:
    item = {
        "name": cell(row, "客户姓名"),
        "phoneTail": cell(row, "手机尾号后四位数（切勿上传完整手机号）"),
        "manager": cell(row, "客户经理名字"),
    }
    if item["name"] or item["phoneTail"] or item["manager"]:
        out.append(item)
print(json.dumps(out, ensure_ascii=False))
`, "utf8");
  const bundledPython = "C:\\Users\\admin\\.cache\\codex-runtimes\\codex-primary-runtime\\dependencies\\python\\python.exe";
  const python = process.env.PYTHON_PATH || (fs.existsSync(bundledPython) ? bundledPython : "python");
  const result = spawnSync(python, [script, input], { encoding: "utf8" });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || "Excel 解析失败").trim();
    throw new Error(message);
  }
  return JSON.parse(result.stdout);
}

function parseUpload({ filename, text, base64 }) {
  const lower = String(filename || "").toLowerCase();
  if (lower.endsWith(".xlsx")) return parseXlsx(base64);
  return parseCsv(text);
}

module.exports = { parseUpload, REQUIRED_HEADERS };
