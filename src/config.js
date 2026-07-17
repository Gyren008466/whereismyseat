const path = require("node:path");

const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT_DIR, "data");
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, "seat-arranger.sqlite");
const PORT = Number(process.env.PORT || 3000);
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_MS || 10 * 60 * 1000);

const ADMIN_USERS = [
  {
    username: "adminA",
    password: process.env.ADMIN_A_PASSWORD || "adminA123",
    role: "super_admin"
  },
  {
    username: "adminB",
    password: process.env.ADMIN_B_PASSWORD || "adminB123",
    role: "admin"
  }
];

const LETTERS = "ABCDEFGHIJ".split("");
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
  J: "#e11d48"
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
