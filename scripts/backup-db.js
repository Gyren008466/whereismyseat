const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const rootDir = path.resolve(__dirname, "..");
const sourcePath = process.argv[2] || path.join(rootDir, "data", "seat-arranger.sqlite");
const outputPath = process.argv[3] || path.join(rootDir, "data", "aliyun-upload", "seat-arranger.sqlite");

fs.mkdirSync(path.dirname(outputPath), { recursive: true });

const sourceDb = new DatabaseSync(sourcePath);
sourceDb.exec("PRAGMA wal_checkpoint(FULL)");
const bytes = sourceDb.serialize();
sourceDb.close();

fs.writeFileSync(outputPath, bytes);
console.log(outputPath);
