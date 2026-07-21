const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, "data");
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "seat-arranger.sqlite");
const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 24 * 60 * 60 * 1000);

function requiredPassword(envName) {
  const value = process.env[envName];
  if (value) return value;
  throw new Error(`${envName} 环境变量未设置`);
}

const ADMIN_USERS = [
  {
    username: "adminA",
    password: requiredPassword("ADMIN_A_PASSWORD"),
    role: "super_admin"
  },
  {
    username: "adminB",
    password: requiredPassword("ADMIN_B_PASSWORD"),
    role: "admin"
  },
  {
    username: "guangqihui",
    password: requiredPassword("MANAGER_VIEW_PASSWORD"),
    role: "manager_viewer"
  }
];

const LETTERS = [..."ABCDEFGHIJ".split(""), "空"];
const DEFAULT_COLORS = {
  A: "#ef4444",
  B: "#22c55e",
  C: "#2563eb",
  D: "#d97706",
  E: "#db2777",
  F: "#0891b2",
  G: "#7c3aed",
  H: "#65a30d",
  I: "#475569",
  J: "#e11d48",
  空: "#64748b"
};

module.exports = {
  ROOT_DIR,
  DATA_DIR,
  DB_PATH,
  PORT,
  SESSION_TTL_MS,
  ADMIN_USERS,
  LETTERS,
  DEFAULT_COLORS
};
