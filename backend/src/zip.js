'use strict';
// Small ZIP writer without compression (JPEGs are compressed already) and without third-party packages.
// Writes file by file into the response stream. Limits of the classic ZIP format: 4 GB, 65535 files.

const fs = require('fs');
const zlib = require('zlib');

const MAX_BYTES = 3.9 * 1024 * 1024 * 1024;
const MAX_FILES = 65000;

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}
const write = (out, buf) => new Promise((resolve, reject) => {
  if (out.destroyed) return reject(new Error('Connection closed'));
  if (out.write(buf)) resolve(); else out.once('drain', resolve);
});

// entries: [{ name, path }]. Missing files are skipped. Returns the number of files written.
async function writeZip(out, entries) {
  const central = [];
  let offset = 0;
  const { time, date } = dosTime(new Date());
  for (const e of entries) {
    if (central.length >= MAX_FILES) break;
    let data;
    try { data = await fs.promises.readFile(e.path); } catch { continue; }
    if (offset + data.length > MAX_BYTES) break;
    const name = Buffer.from(String(e.name).replace(/[^\w.-]/g, '_').replace(/^\.+/, '') || 'file');
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);           // version needed
    local.writeUInt16LE(0x0800, 6);       // names in UTF-8
    local.writeUInt16LE(0, 8);            // method: stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(time, 12);
    head.writeUInt16LE(date, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(data.length, 20);
    head.writeUInt32LE(data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, name]));
    await write(out, Buffer.concat([local, name]));
    await write(out, data);
    offset += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  await write(out, Buffer.concat([dir, end]));
  return central.length;
}

module.exports = { writeZip };
