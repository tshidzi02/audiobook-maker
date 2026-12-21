// Stitches voice clips together with natural pauses and makes MP3 files.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { SAMPLE_RATE } from './tts/index.js';

const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;

export function silence(ms) {
  const bytes = Math.round(ms * BYTES_PER_MS) & ~1;
  return Buffer.alloc(bytes);
}

// Cut the silence that voice services put at the start and end of a clip,
// so our own pauses decide the rhythm. Then fade the edges to avoid clicks.
export function tidyClip(pcm) {
  const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length - (pcm.length % 2));
  const samples = buf.length / 2;
  const threshold = 500;
  let start = 0;
  while (start < samples && Math.abs(buf.readInt16LE(start * 2)) < threshold) start++;
  let end = samples - 1;
  while (end > start && Math.abs(buf.readInt16LE(end * 2)) < threshold) end--;
  const pad = Math.round(SAMPLE_RATE * 0.04);
  start = Math.max(0, start - pad);
  end = Math.min(samples - 1, end + pad);
  if (end <= start) return Buffer.alloc(0);
  const out = Buffer.from(buf.subarray(start * 2, (end + 1) * 2));
  const fade = Math.min(Math.round(SAMPLE_RATE * 0.012), Math.floor(out.length / 4));
  const n = out.length / 2;
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    out.writeInt16LE(Math.round(out.readInt16LE(i * 2) * g), i * 2);
    out.writeInt16LE(Math.round(out.readInt16LE((n - 1 - i) * 2) * g), (n - 1 - i) * 2);
  }
  return out;
}

function runFfmpeg(args, input) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg is missing. Run "npm install" in the server folder.'));
    const p = spawn(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    const chunks = [];
    let err = '';
    p.stdout.on('data', (d) => chunks.push(d));
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error('ffmpeg failed: ' + err.slice(-400)))));
    if (input) { p.stdin.on('error', () => {}); p.stdin.end(input); } else p.stdin.end();
  });
}

// PCM -> MP3, with loudness evened out like a real audiobook (about -18 LUFS).
export async function pcmToMp3(pcm, { title, artist, album, track } = {}) {
  const meta = [];
  if (title) meta.push('-metadata', `title=${title}`);
  if (artist) meta.push('-metadata', `artist=${artist}`);
  if (album) meta.push('-metadata', `album=${album}`);
  if (track) meta.push('-metadata', `track=${track}`);
  meta.push('-metadata', 'genre=Audiobook');
  return runFfmpeg([
    '-f', 's16le', '-ar', String(SAMPLE_RATE), '-ac', '1', '-i', 'pipe:0',
    '-af', 'highpass=f=60,loudnorm=I=-18:TP=-3:LRA=11',
    '-ar', '44100', '-ac', '1', '-codec:a', 'libmp3lame', '-b:a', '96k',
    ...meta, '-f', 'mp3', 'pipe:1',
  ], pcm);
}

// Join chapter MP3s into one book with chapter markers.
// format 'mp3' gives full-book.mp3; format 'm4b' gives an Apple-style
// audiobook (AAC) that apps like Apple Books, Smart AudioBook Player
// and BookPlayer show with chapters.
export async function joinChapters(parts, { title, artist, format = 'mp3' }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audiobook-'));
  try {
    const list = [];
    const clean = (v) => String(v || '').replace(/[=;#\\\n]/g, ' ');
    const chapterMeta = [';FFMETADATA1', `title=${clean(title)}`, `album=${clean(title)}`, `artist=${clean(artist)}`, 'genre=Audiobook'];
    let at = 0;
    for (let i = 0; i < parts.length; i++) {
      const file = path.join(dir, `p${i}.mp3`);
      await fs.writeFile(file, parts[i].data);
      list.push(`file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
      const ms = Math.round(parts[i].durationMs);
      chapterMeta.push('[CHAPTER]', 'TIMEBASE=1/1000', `START=${at}`, `END=${at + ms}`, `title=${clean(parts[i].title || `Chapter ${i + 1}`)}`);
      at += ms;
    }
    const listFile = path.join(dir, 'list.txt');
    const metaFile = path.join(dir, 'meta.txt');
    await fs.writeFile(listFile, list.join('\n'));
    await fs.writeFile(metaFile, chapterMeta.join('\n'));
    const inputs = ['-f', 'concat', '-safe', '0', '-i', listFile, '-i', metaFile, '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1'];
    const out = path.join(dir, format === 'm4b' ? 'full.m4b' : 'full.mp3');
    if (format === 'm4b') {
      await runFfmpeg([...inputs, '-c:a', 'aac', '-b:a', '64k', '-ac', '1', '-movflags', '+faststart', '-metadata', 'media_type=2', '-f', 'ipod', out]);
    } else {
      await runFfmpeg([...inputs, '-c', 'copy', '-id3v2_version', '3', out]);
    }
    return await fs.readFile(out);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export function pcmDurationMs(pcm) {
  return pcm.length / BYTES_PER_MS;
}
