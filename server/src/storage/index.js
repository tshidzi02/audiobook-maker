// Where books, scripts and audio are kept.
// On your computer: the server/data folder.
// Online: a Firebase / Google Cloud Storage bucket (set STORAGE_BUCKET).
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header || '');
  if (!m) return null;
  let start = m[1] === '' ? null : Number(m[1]);
  let end = m[2] === '' ? null : Number(m[2]);
  if (start === null && end === null) return null;
  if (start === null) { start = Math.max(0, size - end); end = size - 1; }
  if (end === null || end >= size) end = size - 1;
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

function sendStream(req, res, size, contentType, open) {
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache'); // always send the newest version
  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    res.status(416).setHeader('Content-Range', `bytes */${size}`);
    return res.end();
  }
  if (range) {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    res.setHeader('Content-Length', range.end - range.start + 1);
    open(range.start, range.end).pipe(res);
  } else {
    res.setHeader('Content-Length', size);
    open().pipe(res);
  }
}

class LocalStorage {
  constructor(root) { this.root = root; }
  file(key) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root))) throw new Error('Bad path');
    return full;
  }
  async put(key, data) {
    const full = this.file(key);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    const tmp = `${full}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    await fsp.writeFile(tmp, data);
    // Windows (antivirus, a music player or the browser) can briefly lock a
    // file. Try the safe rename for a few seconds, then write directly.
    for (let i = 0; i < 12; i++) {
      try { await fsp.rename(tmp, full); return; } catch (err) {
        if (!['EPERM', 'EACCES', 'EBUSY', 'EEXIST'].includes(err.code)) { await fsp.rm(tmp, { force: true }); throw err; }
        await new Promise((r) => setTimeout(r, 100 + i * 150));
      }
    }
    await fsp.rm(tmp, { force: true }).catch(() => {});
    for (let i = 0; ; i++) {
      try { await fsp.writeFile(full, data); return; } catch (err) {
        if (i >= 10) throw new Error(`Windows would not let the app save ${path.basename(full)}. Close any program that has it open (music player, antivirus scan) and press Resume.`);
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  async get(key) {
    try { return await fsp.readFile(this.file(key)); } catch { return null; }
  }
  async exists(key) {
    try { await fsp.access(this.file(key)); return true; } catch { return false; }
  }
  async listDirs(prefix) {
    try {
      const items = await fsp.readdir(this.file(prefix), { withFileTypes: true });
      return items.filter((d) => d.isDirectory()).map((d) => d.name);
    } catch { return []; }
  }
  async listFiles(prefix) {
    try {
      const items = await fsp.readdir(this.file(prefix), { withFileTypes: true });
      return items.filter((d) => d.isFile()).map((d) => d.name);
    } catch { return []; }
  }
  async removePrefix(prefix) {
    await fsp.rm(this.file(prefix), { recursive: true, force: true });
  }
  async send(req, res, key, contentType) {
    const full = this.file(key);
    let stat;
    try { stat = await fsp.stat(full); } catch { return res.status(404).json({ error: 'Not found' }); }
    sendStream(req, res, stat.size, contentType, (start, end) =>
      fs.createReadStream(full, start === undefined ? {} : { start, end }));
  }
}

class BucketStorage {
  constructor(bucketName) {
    this.ready = import('@google-cloud/storage').then(({ Storage }) => new Storage().bucket(bucketName));
  }
  async put(key, data) { await (await this.ready).file(key).save(data, { resumable: false }); }
  async get(key) {
    try { const [buf] = await (await this.ready).file(key).download(); return buf; } catch { return null; }
  }
  async exists(key) { const [ok] = await (await this.ready).file(key).exists(); return ok; }
  async listDirs(prefix) {
    const bucket = await this.ready;
    const p = prefix.endsWith('/') ? prefix : prefix + '/';
    const [, , apiResponse] = await bucket.getFiles({ prefix: p, delimiter: '/', autoPaginate: false });
    return (apiResponse?.prefixes || []).map((x) => x.slice(p.length).replace(/\/$/, ''));
  }
  async listFiles(prefix) {
    const p = prefix.endsWith('/') ? prefix : prefix + '/';
    const [files] = await (await this.ready).getFiles({ prefix: p, delimiter: '/' });
    return files.map((f) => f.name.slice(p.length)).filter(Boolean);
  }
  async removePrefix(prefix) { await (await this.ready).deleteFiles({ prefix, force: true }); }
  async send(req, res, key, contentType) {
    const file = (await this.ready).file(key);
    let meta;
    try { [meta] = await file.getMetadata(); } catch { return res.status(404).json({ error: 'Not found' }); }
    sendStream(req, res, Number(meta.size), contentType, (start, end) =>
      file.createReadStream(start === undefined ? {} : { start, end }));
  }
}

export const storage = config.storageBucket
  ? new BucketStorage(config.storageBucket)
  : new LocalStorage(config.dataDir);

export async function putJSON(key, obj) { await storage.put(key, Buffer.from(JSON.stringify(obj, null, 1))); }
export async function getJSON(key) {
  const buf = await storage.get(key);
  return buf ? JSON.parse(buf.toString('utf8')) : null;
}
