#!/usr/bin/env node
// Packs an addon folder into <id>-<version>.mzaddon (a zip with manifest.json at the
// root). No dependencies: a minimal zip writer on node:zlib's raw deflate.
//
// Usage: node scripts/pack-test-addon.mjs [folder]
// Default folder: src-tauri/addons-test/regression
// Output:         src-tauri/addons-test/dist/<id>-<version>.mzaddon (gitignored)
import fs from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';

const repoRoot = path.resolve(import.meta.dirname, '..');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push({ full, name: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

/** Minimal zip: deflate entries, UTF-8 names, no extras/comments. */
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const { time, date } = dosDateTime();

  for (const f of files) {
    const data = fs.readFileSync(f.full);
    const compressed = deflateRawSync(data);
    const crc = crc32(data);
    const name = Buffer.from(f.name, 'utf8');

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    parts.push(local, name, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // central directory header
    cd.writeUInt16LE(20, 4); // version made by
    cd.writeUInt16LE(20, 6); // version needed
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30); // extra
    cd.writeUInt16LE(0, 32); // comment
    cd.writeUInt16LE(0, 34); // disk number
    cd.writeUInt16LE(0, 36); // internal attrs
    cd.writeUInt32LE(0, 38); // external attrs
    cd.writeUInt32LE(offset, 42); // local header offset
    central.push(Buffer.concat([cd, name]));

    offset += 30 + name.length + compressed.length;
  }

  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, cdBuf, eocd]);
}

const folder = path.resolve(repoRoot, process.argv[2] ?? 'src-tauri/addons-test/regression');
const manifestPath = path.join(folder, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  console.error(`no manifest.json at the folder root: ${folder}`);
  process.exit(1);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (!manifest.id || !manifest.version) {
  console.error('manifest.json needs "id" and "version"');
  process.exit(1);
}

const files = walk(folder).sort((a, b) => a.name.localeCompare(b.name));
if (!files.some((f) => f.name === 'manifest.json')) {
  console.error('manifest.json must sit at the folder root (no wrapping folder)');
  process.exit(1);
}

const outDir = path.join(repoRoot, 'src-tauri/addons-test/dist');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${manifest.id}-${manifest.version}.mzaddon`);
fs.writeFileSync(out, zip(files));
console.log(`wrote ${path.relative(repoRoot, out)} (${files.length} files: ${files.map((f) => f.name).join(', ')})`);
