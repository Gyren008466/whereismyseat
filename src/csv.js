const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TextDecoder } = require("node:util");

const REQUIRED_HEADERS = ["客户姓名", "手机尾号后四位数（切勿上传完整手机号）", "客户经理名字"];
const HEADER_ALIASES = {
  name: ["客户姓名", "姓名", "客户名字"],
  phoneTail: ["手机尾号后四位数（切勿上传完整手机号）", "手机尾号后四位数", "手机尾号后4位", "手机号后四位", "手机尾号", "尾号"],
  manager: ["客户经理名字", "客户经理", "客户经理姓名"]
};

function normalizeHeader(value) {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\u2060]/g, "")
    .replace(/\s+/g, "")
    .replace(/[（）]/g, char => (char === "（" ? "(" : ")"))
    .trim();
}

function findHeaderIndexes(headers) {
  const normalizedHeaders = headers.map(normalizeHeader);
  const findIndex = key => {
    const aliases = HEADER_ALIASES[key].map(normalizeHeader);
    return normalizedHeaders.findIndex(header => aliases.includes(header));
  };
  const indexes = {
    name: findIndex("name"),
    phoneTail: findIndex("phoneTail"),
    manager: findIndex("manager")
  };
  if (indexes.name === -1) throw new Error("缺少表头：客户姓名");
  if (indexes.phoneTail === -1) throw new Error("缺少表头：手机尾号后四位数（切勿上传完整手机号）");
  if (indexes.manager === -1) throw new Error("缺少表头：客户经理名字");
  return indexes;
}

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
  let headerRowIndex = -1;
  let indexes = null;
  for (let index = 0; index < Math.min(lines.length, 10); index++) {
    try {
      indexes = findHeaderIndexes(parseCsvLine(lines[index]));
      headerRowIndex = index;
      break;
    } catch {}
  }
  if (headerRowIndex === -1) findHeaderIndexes(parseCsvLine(lines[0]));
  return lines.slice(headerRowIndex + 1).map(line => {
    const row = parseCsvLine(line);
    return {
      name: row[indexes.name] || "",
      phoneTail: row[indexes.phoneTail] || "",
      manager: row[indexes.manager] || ""
    };
  }).filter(row => row.name || row.phoneTail || row.manager);
}

function decodeCsvText({ text, base64 }) {
  if (base64) {
    const buffer = Buffer.from(base64, "base64");
    const utf8 = new TextDecoder("utf-8").decode(buffer);
    if (!utf8.includes("\uFFFD")) return utf8;
    return new TextDecoder("gb18030").decode(buffer);
  }
  return text;
}

function parseXlsx(base64) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seat-xlsx-"));
  const input = path.join(tmpDir, "input.xlsx");
  const script = path.join(tmpDir, "parse_xlsx.py");
  fs.writeFileSync(input, Buffer.from(base64, "base64"));
  fs.writeFileSync(script, `
import json, sys
from openpyxl import load_workbook
aliases = {
    "name": ["客户姓名", "姓名", "客户名字"],
    "phoneTail": ["手机尾号后四位数（切勿上传完整手机号）", "手机尾号后四位数", "手机尾号后4位", "手机号后四位", "手机尾号", "尾号"],
    "manager": ["客户经理名字", "客户经理", "客户经理姓名"],
}
def normalize(value):
    text = "" if value is None else str(value)
    text = text.replace("\\ufeff", "")
    for char in ["\\u200b", "\\u200c", "\\u200d", "\\u2060", " ", "\\t", "\\n", "\\r"]:
        text = text.replace(char, "")
    return text.replace("（", "(").replace("）", ")").strip()
def find_indexes(headers):
    normalized = [normalize(v) for v in headers]
    result = {}
    for key, names in aliases.items():
        wanted = [normalize(name) for name in names]
        result[key] = next((i for i, header in enumerate(normalized) if header in wanted), -1)
    if result["name"] == -1:
        raise ValueError("缺少表头：客户姓名")
    if result["phoneTail"] == -1:
        raise ValueError("缺少表头：手机尾号后四位数（切勿上传完整手机号）")
    if result["manager"] == -1:
        raise ValueError("缺少表头：客户经理名字")
    return result
wb = load_workbook(sys.argv[1], data_only=True)
ws = wb.active
rows = list(ws.iter_rows(values_only=True))
if not rows:
    raise SystemExit("文件为空")
header_row_index = -1
indexes = None
for i, row in enumerate(rows[:10]):
    try:
        indexes = find_indexes(row)
        header_row_index = i
        break
    except ValueError:
        pass
if header_row_index == -1:
    try:
        find_indexes(rows[0])
    except ValueError as error:
        raise SystemExit(str(error))
def cell(row, index):
    value = row[index] if index < len(row) else ""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip()
out = []
for row in rows[header_row_index + 1:]:
    item = {
        "name": cell(row, indexes["name"]),
        "phoneTail": cell(row, indexes["phoneTail"]),
        "manager": cell(row, indexes["manager"]),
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
  if (lower.endsWith(".xls")) throw new Error("暂不支持 .xls 文件，请另存为 .xlsx 或 CSV 后上传");
  return parseCsv(decodeCsvText({ text, base64 }));
}

module.exports = { parseUpload, REQUIRED_HEADERS };
