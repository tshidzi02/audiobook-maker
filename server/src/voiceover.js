// Video voiceover: a separate page from the audiobooks.
// It reads a script split into "Part" headings (each can carry the time it
// starts in the video, e.g. "Part 3 | 0:26"), records every part with no
// chapter title and no lead-in silence, and lines the parts up on the
// video's timeline. Nothing here changes how audiobooks are made.
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import express from 'express';
import JSZip from 'jszip';
import ffmpegPath from 'ffmpeg-static';
import { storage, putJSON, getJSON } from './storage/index.js';
import { PERSONAS, pickProvider, personaVoice, speak, SAMPLE_RATE } from './tts/index.js';
import { chargeChars } from './budget.js';
import { silence, tidyClip, pcmToMp3, pcmDurationMs } from './audio.js';
import { splitLong, runPool } from './script/index.js';

const MAX_SPEED = 1.12; // the most a part is sped up to fit its slot
const GAP_MS = 150; // breathing room kept before the next part starts
const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
const running = new Map(); // project id -> { cancel }

const key = (id, file) => `voiceovers/${id}/${file}`;
const pad = (n) => String(n).padStart(2, '0');
const partPcm = (i) => `parts/p${pad(i + 1)}.pcm`;
const partMp3 = (i) => `part-${pad(i + 1)}.mp3`;
const FULL = 'voiceover-full.mp3';

// ---------- reading the script ----------
// "0:26", "1:03.5", "1:02:03" -> milliseconds
export function parseTime(text) {
  const m = /(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?:[.,](\d{1,3}))?/.exec(String(text || ''));
  if (!m) return null;
  const [, h, mi, s, frac] = m;
  return ((Number(h || 0) * 60 + Number(mi)) * 60 + Number(s)) * 1000 + (frac ? Math.round(Number(`0.${frac}`) * 1000) : 0);
}

export function formatTime(ms) {
  if (ms == null) return '';
  const t = Math.max(0, Math.round(ms / 100) / 10);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1).replace(/\.0$/, '')}`;
}

// Headings look like "Part 3", "Part 3 | 0:26", "Part 3 - 0:26" or "Part 3 (0:26)".
export function parseScript(text) {
  const parts = [];
  let cur = null;
  for (const raw of String(text || '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = line.length < 80 && /^part\s*\d+\b/i.exec(line);
    if (heading) {
      cur = { label: line.replace(/\s*[|–—-]?\s*\(?\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\)?\s*$/, '').trim() || line, startMs: parseTime(line.slice(heading[0].length)), text: '' };
      parts.push(cur);
      continue;
    }
    if (!line) continue;
    if (!cur) { cur = { label: 'Part 1', startMs: 0, text: '' }; parts.push(cur); }
    cur.text += (cur.text ? ' ' : '') + line;
  }
  return parts.filter((p) => p.text.trim());
}

// ---------- audio helpers ----------
function speedUp(pcm, ratio) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg is missing. Run "npm install" in the server folder.'));
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0',
      '-af', `atempo=${ratio.toFixed(4)}`, '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1', 'pipe:1']);
    const out = [];
    let err = '';
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error('ffmpeg failed: ' + err.slice(-300)))));
    p.stdin.on('error', () => {});
    p.stdin.end(pcm);
  });
}

const msToBytes = (ms) => Math.round(ms * BYTES_PER_MS) & ~1;

// ---------- projects ----------
async function load(id) {
  const p = await getJSON(key(id, 'project.json'));
  if (p && p.status === 'recording' && !running.has(id)) p.status = 'stopped'; // the server restarted mid-way
  return p;
}
async function save(p) {
  p.updatedAt = new Date().toISOString();
  await putJSON(key(p.id, 'project.json'), p);
  return p;
}

async function list() {
  const ids = await storage.listDirs('voiceovers');
  const all = (await Promise.all(ids.map((id) => load(id).catch(() => null)))).filter(Boolean);
  return all
    .map(({ id, title, status, createdAt, parts }) => ({ id, title, status, createdAt, parts: parts.length }))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

async function create(body) {
  const parts = parseScript(body.script);
  if (!parts.length) throw new Error('The script is empty. Paste it in, with headings like "Part 1 | 0:00".');
  if (parts.length > 200) throw new Error('That is more than 200 parts. Split it into two voiceovers.');
  const provider = pickProvider(body.provider);
  const narrator = PERSONAS.some((x) => x.id === body.narrator) ? body.narrator : PERSONAS[0].id;
  const { voice } = await personaVoice(provider, narrator);
  const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
  const project = {
    id,
    title: String(body.title || '').trim().slice(0, 120) || 'Video voiceover',
    createdAt: new Date().toISOString(),
    provider, narrator, voiceId: voice.id,
    fit: body.fit !== false,
    videoMs: parseTime(body.videoLength),
    status: 'recording', error: null,
    parts: parts.map((p) => ({ ...p, status: 'waiting' })),
    full: null,
  };
  await save(project);
  run(id);
  return project;
}

// One part, read straight through: no title, no lead-in silence.
async function recordPart(project, i) {
  const part = project.parts[i];
  const persona = PERSONAS.find((x) => x.id === project.narrator) || PERSONAS[0];
  const style = `Read as ${persona.style}. This is a clear, friendly voiceover for a how-to video; keep a steady pace.`;
  const pieces = splitLong(part.text);
  const bufs = [];
  for (let n = 0; n < pieces.length; n++) {
    // AI SAVER: the same sentence in the same voice is never paid for twice.
    const ck = `cache/voiceover/${crypto.createHash('sha256').update(JSON.stringify([project.provider, project.voiceId, style, pieces[n]])).digest('hex')}.pcm`;
    let pcm = await storage.get(ck);
    if (!pcm) {
      await chargeChars(pieces[n].length, 'voice');
      pcm = await speak(project.provider, { text: pieces[n], voice: project.voiceId, style, tags: [] });
      await storage.put(ck, pcm).catch(() => {});
    }
    bufs.push(tidyClip(pcm));
    if (n < pieces.length - 1) bufs.push(silence(250));
  }
  await storage.put(key(project.id, partPcm(i)), Buffer.concat(bufs));
}

// Put every part at its start time. Too long for its slot? Speed it up a
// little (up to 12%) if allowed; anything still too long pushes the next part.
async function buildTimeline(project) {
  const clips = [];
  let cursor = 0;
  for (let i = 0; i < project.parts.length; i++) {
    const part = project.parts[i];
    let clip = await storage.get(key(project.id, partPcm(i)));
    if (!clip) throw new Error(`${part.label} has no audio yet. Press Resume.`);
    const wanted = part.startMs ?? (i === 0 ? 0 : cursor + 400);
    const at = Math.max(wanted, cursor);
    const nextStart = i + 1 < project.parts.length ? project.parts[i + 1].startMs : project.videoMs;
    const room = nextStart != null ? nextStart - at - GAP_MS : Infinity;
    let ms = pcmDurationMs(clip);
    part.speed = 1;
    if (project.fit && room > 500 && ms > room) {
      const ratio = Math.min(MAX_SPEED, ms / room);
      clip = await speedUp(clip, ratio);
      ms = pcmDurationMs(clip);
      part.speed = Math.round(ratio * 100) / 100;
    }
    part.placedMs = Math.round(at);
    part.lateMs = Math.round(at - wanted);
    part.clipMs = Math.round(ms);
    part.overMs = room === Infinity ? 0 : Math.max(0, Math.round(ms - room));
    cursor = at + ms;
    clips.push({ at, clip });
    await storage.put(key(project.id, `audio/${partMp3(i)}`), await pcmToMp3(clip, { title: part.label, album: project.title, track: i + 1 }));
  }
  const totalMs = Math.max(cursor + 300, project.videoMs || 0);
  const track = Buffer.alloc(msToBytes(totalMs));
  for (const { at, clip } of clips) clip.copy(track, msToBytes(at));
  await storage.put(key(project.id, `audio/${FULL}`), await pcmToMp3(track, { title: project.title }));
  project.full = { file: FULL, durationMs: Math.round(totalMs) };
}

async function run(id) {
  if (running.has(id)) return;
  const job = { cancel: false };
  running.set(id, job);
  let project = await load(id);
  try {
    project.status = 'recording';
    project.error = null;
    await save(project);
    const todo = project.parts.map((p, i) => i).filter((i) => project.parts[i].status !== 'done');
    await runPool(todo, 2, async (i) => {
      if (job.cancel) return;
      project.parts[i].status = 'recording';
      await recordPart(project, i);
      project.parts[i].status = 'done';
      await save(project);
    });
    if (job.cancel) { project.status = 'stopped'; await save(project); return; }
    project.status = 'joining';
    await save(project);
    await buildTimeline(project);
    project.status = 'done';
    await save(project);
  } catch (err) {
    console.error('Voiceover failed:', err);
    project.parts.forEach((p) => { if (p.status === 'recording') p.status = 'waiting'; });
    project.status = 'error';
    project.error = String(err.message || err);
    await save(project).catch(() => {});
  } finally {
    running.delete(id);
  }
}

// ---------- routes (mounted at /api/voiceover) ----------
export const voiceoverRouter = express.Router();

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error(err);
  res.status(err.status && err.status < 500 ? err.status : 400).json({ error: String(err.message || err) });
});

async function getOr404(req) {
  const id = String(req.params.id || '');
  const p = /^[a-z0-9-]+$/.test(id) ? await load(id) : null;
  if (!p) throw Object.assign(new Error('Voiceover not found'), { status: 404 });
  return p;
}

voiceoverRouter.get('/', wrap(async (req, res) => res.json(await list())));

voiceoverRouter.post('/preview', wrap(async (req, res) => res.json(parseScript(req.body?.script))));

voiceoverRouter.post('/', wrap(async (req, res) => res.json(await create(req.body || {}))));

voiceoverRouter.get('/:id', wrap(async (req, res) => res.json(await getOr404(req))));

voiceoverRouter.delete('/:id', wrap(async (req, res) => {
  const p = await getOr404(req);
  const job = running.get(p.id);
  if (job) job.cancel = true;
  await storage.removePrefix(`voiceovers/${p.id}/`);
  res.json({ ok: true });
}));

voiceoverRouter.post('/:id/stop', wrap(async (req, res) => {
  const p = await getOr404(req);
  const job = running.get(p.id);
  if (job) job.cancel = true;
  res.json({ stopped: Boolean(job) });
}));

voiceoverRouter.post('/:id/resume', wrap(async (req, res) => {
  const p = await getOr404(req);
  run(p.id);
  res.json({ ok: true });
}));

// Change one part's words and/or start time, record it again, re-line up.
voiceoverRouter.post('/:id/parts/:n', wrap(async (req, res) => {
  const p = await getOr404(req);
  if (running.has(p.id)) throw new Error('Wait until the recording has finished.');
  const i = Number(req.params.n) - 1;
  const part = p.parts[i];
  if (!part) throw Object.assign(new Error('Part not found'), { status: 404 });
  const text = typeof req.body?.text === 'string' ? req.body.text.replace(/\s+/g, ' ').trim() : part.text;
  if (!text) throw new Error('That part is empty.');
  const textChanged = text !== part.text;
  part.text = text;
  if (req.body?.start !== undefined) part.startMs = String(req.body.start).trim() === '' ? null : parseTime(req.body.start);
  if (textChanged || req.body?.rerecord || part.status !== 'done') part.status = 'waiting';
  await save(p);
  run(p.id);
  res.json(p);
}));

voiceoverRouter.get('/:id/audio/:file', wrap(async (req, res) => {
  const p = await getOr404(req);
  const file = String(req.params.file);
  if (!/^[\w.-]+\.mp3$/.test(file)) return res.status(404).end();
  if (req.query.download) {
    const nice = `${p.title.replace(/[^\w\s-]/g, '').trim() || 'voiceover'} - ${file}`;
    res.setHeader('Content-Disposition', `attachment; filename="${nice}"`);
  }
  await storage.send(req, res, key(p.id, `audio/${file}`), 'audio/mpeg');
}));

// Every part, the full track and a cue sheet in one zip.
voiceoverRouter.get('/:id/zip', wrap(async (req, res) => {
  const p = await getOr404(req);
  const zip = new JSZip();
  const cue = [`${p.title}`, '', 'File            Starts at   Length'];
  for (let i = 0; i < p.parts.length; i++) {
    const data = await storage.get(key(p.id, `audio/${partMp3(i)}`));
    if (!data) continue;
    zip.file(partMp3(i), data);
    const part = p.parts[i];
    cue.push(`${partMp3(i).padEnd(16)}${formatTime(part.placedMs).padEnd(12)}${formatTime(part.clipMs)}   ${part.label}`);
  }
  const full = await storage.get(key(p.id, `audio/${FULL}`));
  if (full) zip.file(FULL, full);
  zip.file('cue-sheet.txt', cue.join('\r\n') + '\r\n\r\nvoiceover-full.mp3 is already lined up: put it at 0:00 under the video.\r\n');
  const buf = await zip.generateAsync({ type: 'nodebuffer' });
  const nice = `${p.title.replace(/[^\w\s-]/g, '').trim() || 'voiceover'}.zip`;
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${nice}"`);
  res.end(buf);
}));
