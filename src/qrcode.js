// Minimal QR generator for byte-mode, version 3, error correction L.
// Version 3-L keeps the fixed check-in URL less dense and easier to scan from screens.
const VERSION = 3;
const SIZE = 29;
const DATA_CODEWORDS = 55;
const ECC_CODEWORDS = 15;

const EXP = new Array(512);
const LOG = new Array(256);
let x = 1;
for (let i = 0; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function generatorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= gfMul(poly[j], EXP[i]);
      next[j + 1] ^= poly[j];
    }
    poly = next;
  }
  return poly;
}

function reedSolomon(data, degree) {
  const gen = generatorPoly(degree);
  const ecc = new Array(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ ecc[0];
    for (let i = 0; i < degree - 1; i++) {
      ecc[i] = ecc[i + 1] ^ gfMul(gen[i + 1], factor);
    }
    ecc[degree - 1] = gfMul(gen[degree], factor);
  }
  return ecc;
}

function bitsToBytes(bits) {
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | (bits[i + j] || 0);
    bytes.push(byte);
  }
  return bytes;
}

function appendBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

function encodeData(text) {
  const bytes = Array.from(Buffer.from(text, "utf8"));
  if (bytes.length > DATA_CODEWORDS - 2) throw new Error("签到链接过长，二维码版本需要升级");
  const bits = [];
  appendBits(bits, 0b0100, 4);
  appendBits(bits, bytes.length, 8);
  for (const byte of bytes) appendBits(bits, byte, 8);
  const maxBits = DATA_CODEWORDS * 8;
  appendBits(bits, 0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = bitsToBytes(bits);
  let pad = 0;
  while (data.length < DATA_CODEWORDS) data.push(pad++ % 2 ? 0x11 : 0xec);
  return data;
}

function makeMatrix() {
  return Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => null));
}

function set(matrix, reserved, r, c, value) {
  if (r < 0 || c < 0 || r >= SIZE || c >= SIZE) return;
  matrix[r][c] = value;
  reserved[r][c] = true;
}

function finder(matrix, reserved, r, c) {
  for (let y = -1; y <= 7; y++) {
    for (let xx = -1; xx <= 7; xx++) {
      const rr = r + y;
      const cc = c + xx;
      if (rr < 0 || cc < 0 || rr >= SIZE || cc >= SIZE) continue;
      const dark = y >= 0 && y <= 6 && xx >= 0 && xx <= 6 &&
        (y === 0 || y === 6 || xx === 0 || xx === 6 || (y >= 2 && y <= 4 && xx >= 2 && xx <= 4));
      set(matrix, reserved, rr, cc, dark);
    }
  }
}

function alignment(matrix, reserved, centerR, centerC) {
  for (let r = -2; r <= 2; r++) {
    for (let c = -2; c <= 2; c++) {
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      set(matrix, reserved, centerR + r, centerC + c, dark);
    }
  }
}

function setupPatterns(matrix, reserved) {
  finder(matrix, reserved, 0, 0);
  finder(matrix, reserved, 0, SIZE - 7);
  finder(matrix, reserved, SIZE - 7, 0);
  for (let i = 8; i < SIZE - 8; i++) {
    set(matrix, reserved, 6, i, i % 2 === 0);
    set(matrix, reserved, i, 6, i % 2 === 0);
  }
  alignment(matrix, reserved, SIZE - 7, SIZE - 7);
  set(matrix, reserved, 4 * VERSION + 9, 8, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      set(matrix, reserved, 8, i, false);
      set(matrix, reserved, i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    set(matrix, reserved, 8, SIZE - 1 - i, false);
    set(matrix, reserved, SIZE - 1 - i, 8, false);
  }
}

function formatBits(mask) {
  let data = (0b01 << 3) | mask;
  let value = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((value >>> i) & 1) value ^= poly << (i - 10);
  }
  return (((data << 10) | value) ^ 0x5412) & 0x7fff;
}

function placeFormat(matrix, reserved, mask) {
  const bits = formatBits(mask);
  const coords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  const coords2 = [[SIZE-1,8],[SIZE-2,8],[SIZE-3,8],[SIZE-4,8],[SIZE-5,8],[SIZE-6,8],[SIZE-7,8],[8,SIZE-8],[8,SIZE-7],[8,SIZE-6],[8,SIZE-5],[8,SIZE-4],[8,SIZE-3],[8,SIZE-2],[8,SIZE-1]];
  for (let i = 0; i < 15; i++) {
    const bit = ((bits >>> i) & 1) === 1;
    set(matrix, reserved, coords1[i][0], coords1[i][1], bit);
    set(matrix, reserved, coords2[i][0], coords2[i][1], bit);
  }
}

function maskBit(mask, r, c) {
  if (mask === 0) return (r + c) % 2 === 0;
  return false;
}

function placeData(matrix, reserved, codewords, mask) {
  const bits = [];
  for (const byte of codewords) appendBits(bits, byte, 8);
  let bitIndex = 0;
  let upward = true;
  for (let col = SIZE - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < SIZE; i++) {
      const row = upward ? SIZE - 1 - i : i;
      for (let j = 0; j < 2; j++) {
        const c = col - j;
        if (reserved[row][c]) continue;
        let bit = bits[bitIndex++] === 1;
        if (maskBit(mask, row, c)) bit = !bit;
        matrix[row][c] = bit;
      }
    }
    upward = !upward;
  }
}

function qrSvg(text, scale = 12, margin = 8) {
  const data = encodeData(text);
  const codewords = data.concat(reedSolomon(data, ECC_CODEWORDS));
  const matrix = makeMatrix();
  const reserved = Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => false));
  setupPatterns(matrix, reserved);
  const mask = 0;
  placeData(matrix, reserved, codewords, mask);
  placeFormat(matrix, reserved, mask);
  const full = SIZE + margin * 2;
  let rects = "";
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      if (matrix[r][c]) rects += `<rect x="${(c + margin) * scale}" y="${(r + margin) * scale}" width="${scale}" height="${scale}"/>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full * scale} ${full * scale}" width="${full * scale}" height="${full * scale}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g></svg>`;
}

module.exports = { qrSvg };
