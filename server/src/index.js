import fs from 'node:fs';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { config, APP_VERSION } from './config.js';
import { parseUpload, parseUrl, parsePastedText } from './parsers/index.js';
import { PERSONAS, availableProviders, pickProvider, personaVoice, listVoices, speak } from './tts/index.js';
import { directorAvailable, directorLabel } from './script/index.js';
import { usageThisMonth } from './budget.js';
import { pcmToMp3, tidyClip } from './audio.js';
import {
  MODES, createBook, listBooks, loadBook, deleteBook, loadScript, startScript, updateCast,
  startRecording, startCombine, cancelJob, resume, markInterrupted, saveBook, storage,
} from './jobs.js';
import { voiceoverRouter } from './voiceover.js';

// Keep running if one request or job hits an unexpected error.
process.on('unhandledRejection', (err) => console.error('Unexpected error (server keeps running):', err));
process.on('uncaughtException', (err) => console.error('Unexpected error (server keeps running):', err));

const app = express();
app.use(cors());
app.use(express.json({ limit: '20mb' }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024 } });

// ---------- optional password ----------
const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
app.use('/api', (req, res, next) => {
  if (!config.appPassword || req.path === '/health' || req.path === '/config') return next();
  const given = req.get('x-app-password') || req.query.key || '';
  if (safeEqual(given, config.appPassword)) return next();
  if (config.demoPassword && safeEqual(given, config.demoPassword)) {
    req.isDemo = true;
    if (req.path.startsWith('/voiceover')) return res.status(403).json({ error: 'The video voiceover tool is not part of the demo.' });
    return next();
  }
  res.status(401).json({ error: 'Wrong or missing password.' });
});

const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
  console.error(err);
  res.status(err.status && err.status < 500 ? err.status : 400).json({ error: String(err.message || err) });
});

async function getBookOr404(req) {
  const id = String(req.params.id || '');
  if (!/^[a-z0-9-]+$/.test(id)) throw Object.assign(new Error('Book not found'), { status: 404 });
  const book = await loadBook(id);
  if (!book || (req.isDemo && book.owner !== 'demo')) throw Object.assign(new Error('Book not found'), { status: 404 });
  return book;
}

// ---------- routes ----------
app.get('/api/health', (req, res) => res.json({ ok: true, version: APP_VERSION }));

// AI SAVER: how much of this month's AI allowance is used
app.get('/api/ai-budget', wrap(async (req, res) => res.json(await usageThisMonth())));

app.get('/api/config', wrap(async (req, res) => {
  const providers = availableProviders();
  let defaultProvider = null;
  try { defaultProvider = pickProvider(); } catch { /* none set up */ }
  res.json({
    version: APP_VERSION,
    needsPassword: Boolean(config.appPassword),
    demo: Boolean(config.demoPassword) && (() => { const g = req.get('x-app-password') || ''; return safeEqual(g, config.demoPassword); })(),
    providers, defaultProvider,
    director: directorAvailable(),
    directorLabel: directorLabel(),
    modes: MODES,
    personas: PERSONAS.map(({ id, name, gender, blurb }) => ({ id, name, gender, blurb })),
  });
}));

app.get('/api/books', wrap(async (req, res) => res.json(await listBooks({ demo: Boolean(req.isDemo) }))));

app.post('/api/books', upload.single('file'), wrap(async (req, res) => {
  let parsed;
  let sourceName;
  if (req.file) {
    sourceName = req.file.originalname;
    parsed = await parseUpload(req.file.buffer, req.file.originalname);
  } else if (req.body?.url) {
    sourceName = req.body.url;
    parsed = await parseUrl(req.body.url);
  } else if (req.body?.text) {
    sourceName = 'Pasted text';
    parsed = parsePastedText(req.body.text, req.body.title);
  } else {
    throw new Error('Send a file, a web link or some text.');
  }
  if (req.body?.title) parsed.title = req.body.title;
  res.json(await createBook(parsed, sourceName, { demo: Boolean(req.isDemo) }));
}));

app.get('/api/books/:id', wrap(async (req, res) => res.json(await getBookOr404(req))));

app.patch('/api/books/:id', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  if (typeof req.body.title === 'string' && req.body.title.trim()) book.title = req.body.title.trim().slice(0, 200);
  if (typeof req.body.author === 'string') book.author = req.body.author.trim().slice(0, 200);
  res.json(await saveBook(book));
}));

app.delete('/api/books/:id', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  await deleteBook(book.id);
  res.json({ ok: true });
}));

app.get('/api/books/:id/script', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  const script = await loadScript(book.id);
  if (!script) return res.status(404).json({ error: 'No script yet' });
  res.json(script);
}));

app.post('/api/books/:id/script', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json(await startScript(book, req.body || {}));
}));

app.put('/api/books/:id/cast', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json(await updateCast(book, req.body || {}));
}));

app.post('/api/books/:id/record', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json(await startRecording(book));
}));

app.post('/api/books/:id/combine', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json(await startCombine(book));
}));

app.post('/api/books/:id/stop', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json({ stopped: cancelJob(book.id) });
}));

app.post('/api/books/:id/resume', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  res.json(await resume(book));
}));

app.get('/api/books/:id/audio/:file', wrap(async (req, res) => {
  const book = await getBookOr404(req);
  const file = String(req.params.file);
  if (!/^[\w.-]+\.(mp3|m4b)$/.test(file)) return res.status(404).end();
  if (req.query.download) {
    const nice = `${book.title.replace(/[^\w\s-]/g, '').trim() || 'audiobook'} - ${file}`;
    res.setHeader('Content-Disposition', `attachment; filename="${nice}"`);
  }
  await storage.send(req, res, `books/${book.id}/audio/${file}`, file.endsWith('.m4b') ? 'audio/mp4' : 'audio/mpeg');
}));

app.get('/api/voices', wrap(async (req, res) => {
  const provider = pickProvider(req.query.provider);
  res.json({ provider, voices: await listVoices(provider) });
}));

// Short sample of a voice. Saved so each sample is only paid for once.
const SAMPLE_TEXT = 'The rain had stopped by the time she reached the old house. "Is anyone there?" she called, and somewhere inside, a door creaked open.';
app.get('/api/voices/preview', wrap(async (req, res) => {
  const provider = pickProvider(req.query.provider);
  let voiceId = String(req.query.voice || '');
  let style = String(req.query.style || '').slice(0, 200);
  if (req.query.persona) {
    const { persona, voice } = await personaVoice(provider, String(req.query.persona));
    voiceId = voice.id;
    style = `Read as ${persona.style}.`;
  }
  if (!voiceId) throw new Error('Pick a voice.');
  const hash = crypto.createHash('sha1').update(`${provider}|${voiceId}|${style}|${SAMPLE_TEXT}`).digest('hex').slice(0, 16);
  const key = `previews/${provider}-${hash}.mp3`;
  if (!(await storage.exists(key))) {
    const pcm = await speak(provider, { text: SAMPLE_TEXT, voice: voiceId, style, tags: [] });
    await storage.put(key, await pcmToMp3(tidyClip(pcm)));
  }
  await storage.send(req, res, key, 'audio/mpeg');
}));

// ---------- video voiceover page (its own section, see voiceover.js) ----------
app.use('/api/voiceover', voiceoverRouter);

// ---------- serve the built website if it exists (optional) ----------
if (fs.existsSync(config.clientDist)) {
  app.use(express.static(config.clientDist));
  app.get(/^(?!\/api\/).*/, (req, res) => res.sendFile('index.html', { root: config.clientDist }));
}

app.use((err, req, res, next) => {
  void next;
  if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'That file is bigger than 30 MB.' });
  console.error(err);
  res.status(500).json({ error: String(err.message || err) });
});

const port = Number(process.env.PORT) || config.port;
app.listen(port, async () => {
  console.log('');
  console.log(`  My Audiobook server running on http://localhost:${port}  (v${APP_VERSION})`);
  const p = availableProviders().filter((x) => x.enabled).map((x) => x.label);
  console.log(`  Voices: ${p.length ? p.join(', ') : 'NONE - add a key to server/.env'}`);
  console.log(`  Director: ${directorAvailable() ? directorLabel() : 'off - add ANTHROPIC_API_KEY or OPENAI_API_KEY for smarter scripts'}`);
  console.log(`  Storage: ${config.storageBucket ? 'bucket ' + config.storageBucket : config.dataDir}`);
  console.log('');
  await markInterrupted().catch((e) => console.warn('Could not check old jobs:', e.message));
});
