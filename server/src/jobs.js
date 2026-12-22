// The work behind each book: build the script, cast voices, record audio.
import crypto from 'node:crypto';
import { storage, putJSON, getJSON } from './storage/index.js';
import {
  NARRATOR, chunkText, classicSegments, guessSegments, directChunk, directorAvailable,
  normaliseSegments, runPool,
} from './script/index.js';
import { PERSONAS, castCharacters, pickProvider, personaVoice, speak, listVoices } from './tts/index.js';
import { silence, tidyClip, pcmToMp3, joinChapters, pcmDurationMs } from './audio.js';
import { chargeChars } from './budget.js';

export const MODES = [
  { id: 'classic', name: 'Classic narrator', blurb: 'One narrator reads everything with natural pauses. Cheapest and fastest.' },
  { id: 'performed', name: 'Performed reading', blurb: 'One narrator acts out every character with emotion, like a pro audiobook.' },
  { id: 'fullcast', name: 'Full-cast drama', blurb: 'Every character gets their own voice, like a radio play or graphic novel come alive.' },
];

const PREVIEW_CHARS = 1800;
const TAKE_CHARS = 1800; // characters per Gemini request
const running = new Map(); // bookId -> { cancel: boolean }

const bookKey = (id, file) => `books/${id}/${file}`;
export const newId = () => `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;

export async function loadBook(id) { return getJSON(bookKey(id, 'book.json')); }
export async function saveBook(book) {
  book.updatedAt = new Date().toISOString();
  await putJSON(bookKey(book.id, 'book.json'), book);
  return book;
}
export async function loadSource(id) { return getJSON(bookKey(id, 'source.json')); }
export async function loadScript(id) { return getJSON(bookKey(id, 'script.json')); }
export async function saveScript(id, script) { await putJSON(bookKey(id, 'script.json'), script); }

export async function createBook(parsed, sourceName, { demo = false } = {}) {
  const id = newId();
  const chapters = parsed.chapters.map((c, index) => ({
    index, title: c.title, chars: c.text.length, words: c.text.split(/\s+/).filter(Boolean).length,
  }));
  await putJSON(bookKey(id, 'source.json'), { chapters: parsed.chapters });
  return saveBook({
    id, title: parsed.title || 'Untitled', author: parsed.author || '', sourceName, owner: demo ? 'demo' : 'owner',
    createdAt: new Date().toISOString(), chapters, phase: 'new', progress: null, error: null,
    settings: null, outputs: { chapters: [], full: null },
  });
}

export async function listBooks({ demo = false } = {}) {
  const ids = await storage.listDirs('books');
  const books = (await Promise.all(ids.map((id) => loadBook(id).catch(() => null))))
    .filter(Boolean)
    .filter((b) => !demo || b.owner === 'demo'); // demo visitors only see demo books
  return books.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
}

export async function deleteBook(id) {
  const job = running.get(id);
  if (job) job.cancel = true;
  await storage.removePrefix(`books/${id}/`);
}

export function cancelJob(id) {
  const job = running.get(id);
  if (job) job.cancel = true;
  return Boolean(job);
}

// Books left half-done when the server stopped can be resumed.
export async function markInterrupted() {
  for (const book of await listBooks()) {
    if ((book.phase === 'scripting' || book.phase === 'recording') && !running.has(book.id)) {
      book.error = 'The server stopped while this was being made. Press Resume to carry on.';
      book.resumePhase = book.phase;
      book.phase = 'error';
      await saveBook(book);
    }
  }
}

function startJob(book, phase, work) {
  if (running.has(book.id)) throw new Error('This book is already being worked on.');
  const job = { cancel: false };
  running.set(book.id, job);
  book.phase = phase;
  book.error = null;
  book.resumePhase = null;
  book.progress = { done: 0, total: 1, label: 'Starting…' };
  let lastSave = 0;
  const progress = async (patch) => {
    if (job.cancel) throw new Error('Stopped.');
    Object.assign(book.progress, patch);
    if (Date.now() - lastSave > 1000) { lastSave = Date.now(); await saveBook(book); }
  };
  (async () => {
    try {
      await saveBook(book);
      await work(progress, job);
    } catch (err) {
      console.error(`[${book.id}]`, err);
      book.phase = 'error';
      book.resumePhase = phase;
      book.error = job.cancel ? 'Stopped. Press Resume to carry on.' : String(err.message || err);
      await saveBook(book).catch(() => {});
    } finally {
      if (running.get(book.id) === job) running.delete(book.id);
    }
  })();
  return book;
}

// ---------- Step 1: build the script ----------
export async function startScript(book, settings) {
  const provider = pickProvider(settings.provider);
  const mode = MODES.some((m) => m.id === settings.mode) ? settings.mode : 'classic';
  const chapterIndexes = (settings.chapterIndexes?.length ? settings.chapterIndexes : book.chapters.map((c) => c.index))
    .map(Number).filter((i) => book.chapters[i]).sort((a, b) => a - b);
  if (!chapterIndexes.length) throw new Error('Pick at least one chapter.');
  const narrator = PERSONAS.some((p) => p.id === settings.narrator) ? settings.narrator : PERSONAS[0].id;
  // demo books only ever make a short preview
  book.settings = { mode, provider, narrator, chapterIndexes, previewOnly: book.owner === 'demo' || Boolean(settings.previewOnly), autoRecord: settings.autoRecord !== false };
  // Keep finished chapters that this run doesn't re-make.
  book.outputs = { chapters: (book.outputs?.chapters || []).filter((o) => !chapterIndexes.includes(o.index)), full: null, m4b: null };

  return startJob(book, 'scripting', async (progress) => {
    const source = await loadSource(book.id);
    let chapters = chapterIndexes.map((i) => ({ index: i, title: source.chapters[i].title, text: source.chapters[i].text }));
    if (book.settings.previewOnly) {
      const first = chapters[0];
      let text = '';
      for (const p of first.text.split(/\n{2,}/)) { if (text.length > PREVIEW_CHARS) break; text += (text ? '\n\n' : '') + p; }
      chapters = [{ ...first, text, title: `${first.title} (preview)` }];
    }

    const useDirector = mode !== 'classic' && directorAvailable();
    const tasks = [];
    chapters.forEach((ch, c) => {
      const pieces = mode === 'classic' ? [ch.text] : chunkText(ch.text);
      pieces.forEach((text, p) => tasks.push({ c, p, text, title: ch.title }));
    });
    await progress({ done: 0, total: tasks.length, label: useDirector ? 'The director is reading the book…' : 'Preparing the script…' });

    const characters = new Map(); // lower-case name -> character
    const counts = new Map();
    let done = 0;
    let fallbacks = 0;
    const results = await runPool(tasks, useDirector ? 3 : 1, async (task) => {
      let segs;
      if (mode === 'classic') segs = classicSegments(task.text);
      else if (useDirector) {
        try {
          const r = await directChunk({ bookTitle: book.title, chapterTitle: task.title, text: task.text, knownCharacters: [...characters.values()], demo: book.owner === 'demo' });
          for (const ch of r.newCharacters) {
            const key = ch.name.trim().toLowerCase();
            if (key && key !== 'narrator' && !characters.has(key)) characters.set(key, { ...ch, name: ch.name.trim() });
          }
          segs = normaliseSegments(r.segments);
        } catch (err) {
          console.warn(`[${book.id}] director failed on a passage, using the simple guesser:`, err.message);
          fallbacks++;
          segs = guessSegments(task.text, counts);
        }
      } else segs = guessSegments(task.text, counts);
      done++;
      await progress({ done, label: `Writing the script: passage ${done} of ${tasks.length}` });
      return segs;
    });

    const scriptChapters = chapters.map((ch) => ({ index: ch.index, title: ch.title, segments: [] }));
    tasks.forEach((t, i) => scriptChapters[t.c].segments.push(...results[i]));

    // Merge characters and count their lines
    const lineCounts = new Map();
    for (const ch of scriptChapters) for (const s of ch.segments) {
      if (s.speaker !== NARRATOR) lineCounts.set(s.speaker, (lineCounts.get(s.speaker) || 0) + 1);
    }
    const charList = [];
    for (const [name, lines] of lineCounts) {
      const known = characters.get(name.toLowerCase());
      charList.push({
        name, lines,
        gender: known?.gender || 'unknown', age: known?.age || 'adult',
        description: known?.description || '', voiceHint: known?.voiceHint || '',
      });
    }
    charList.sort((a, b) => b.lines - a.lines);

    const { voice } = await personaVoice(provider, narrator);
    const cast = mode === 'fullcast' ? await castCharacters(provider, charList, voice.id) : {};
    await saveScript(book.id, {
      mode, provider, narrator, narratorVoice: voice.id, characters: charList, cast,
      usedDirector: useDirector, fallbacks, chapters: scriptChapters,
    });

    book.characters = charList.length;
    book.progress = { done: tasks.length, total: tasks.length, label: 'Script ready' };
    if (mode === 'fullcast' && !book.settings.autoRecord) {
      book.phase = 'casting';
      await saveBook(book);
    } else {
      book.phase = 'scripted';
      await saveBook(book);
      running.delete(book.id);
      await startRecording(book);
    }
  });
}

// ---------- Step 2: change who plays whom ----------
export async function updateCast(book, { cast, narratorVoice }) {
  const script = await loadScript(book.id);
  if (!script) throw new Error('Make the script first.');
  const voices = await listVoices(script.provider);
  const ok = (id) => voices.some((v) => v.id === id);
  if (narratorVoice && ok(narratorVoice)) script.narratorVoice = narratorVoice;
  for (const [name, id] of Object.entries(cast || {})) if (ok(id)) script.cast[name] = id;
  await saveScript(book.id, script);
  return script;
}

// ---------- Step 3: record ----------
function directionFor(script, persona, seg, character) {
  const narratorStyle = `Read as ${persona.style}.`;
  if (seg.speaker === NARRATOR) return [narratorStyle, seg.style].filter(Boolean).join(' ');
  const who = character?.description ? `${seg.speaker}: ${character.description}` : seg.speaker;
  if (script.mode === 'performed') {
    return `${narratorStyle} The narrator is now voicing the character ${who}; change the voice to suit them. ${seg.style || ''}`.trim();
  }
  return `Performing the character ${who}. ${seg.style || ''}`.trim();
}

export async function startRecording(book) {
  const script = await loadScript(book.id);
  if (!script) throw new Error('Make the script first.');
  return startJob(book, 'recording', async (progress) => {
    const persona = PERSONAS.find((p) => p.id === script.narrator) || PERSONAS[0];
    const charByName = new Map(script.characters.map((c) => [c.name, c]));
    const allSegs = script.chapters.reduce((n, c) => n + c.segments.length + 1, 0);
    const finished = new Map((book.outputs?.chapters || []).map((o) => [o.index, o]));
    let done = script.chapters.filter((c) => finished.has(c.index)).reduce((n, c) => n + c.segments.length + 1, 0);
    await progress({ done, total: allSegs, label: 'Warming up the voices…' });

    for (const chapter of script.chapters) {
      if (finished.has(chapter.index)) continue;
      const lines = [
        { speaker: NARRATOR, text: chapter.title.replace(/\s*\(preview\)$/, ''), style: 'announcing the chapter title, then a breath', tags: [], pauseAfterMs: 1300 },
        ...chapter.segments,
      ];
      // Group lines into "takes". Gemini counts requests per day, so lines in
      // a row with the same voice are recorded together in one request.
      const voiceOf = (seg) => (seg.speaker === NARRATOR || script.mode !== 'fullcast' ? script.narratorVoice : (script.cast[seg.speaker] || script.narratorVoice));
      const takes = [];
      for (const seg of lines) {
        const voice = voiceOf(seg);
        const style = directionFor(script, persona, seg, charByName.get(seg.speaker));
        const line = { text: seg.text, style, tags: seg.tags || [], pauseAfterMs: seg.pauseAfterMs };
        const last = takes[takes.length - 1];
        const canJoin = script.provider === 'gemini' && last && last.voice === voice && takes.length > 1
          && last.lines.length < 15 && last.chars + seg.text.length <= TAKE_CHARS;
        if (canJoin) { last.lines.push(line); last.chars += seg.text.length; }
        else takes.push({ voice, lines: [line], chars: seg.text.length });
      }
      const clips = await runPool(takes, 3, async (take) => {
        // Each take is kept until its chapter is saved, so Resume never pays twice.
        const id = take.lines.map((l) => `${l.style}|${l.tags.join(',')}|${l.text}`).join('||');
        const clipKey = bookKey(book.id, `clips/${crypto.createHash('sha1').update(`${script.provider}|${take.voice}|${id}`).digest('hex')}.pcm`);
        let pcm = await storage.get(clipKey);
        if (!pcm) {
          await chargeChars(take.chars, 'voice', book.owner === 'demo');
          pcm = take.lines.length === 1
            ? await speak(script.provider, { text: take.lines[0].text, voice: take.voice, tags: take.lines[0].tags, style: take.lines[0].style })
            : await speak(script.provider, { voice: take.voice, parts: take.lines.map((l) => ({ text: l.text, style: l.style })) });
          await storage.put(clipKey, pcm);
        }
        done += take.lines.length;
        await progress({ done, label: `Recording “${chapter.title}” (${done} of ${allSegs} lines)` });
        return tidyClip(pcm);
      });
      const parts = [silence(400)];
      clips.forEach((clip, i) => { parts.push(clip, silence(takes[i].lines[takes[i].lines.length - 1].pauseAfterMs)); });
      parts.push(silence(800));
      const pcm = Buffer.concat(parts);
      const position = script.chapters.indexOf(chapter) + 1;
      const mp3 = await pcmToMp3(pcm, { title: chapter.title, artist: book.author || persona.name, album: book.title, track: position });
      const file = `${/\(preview\)$/.test(chapter.title) ? 'preview' : 'chapter'}-${String(chapter.index + 1).padStart(3, '0')}.mp3`;
      await storage.put(bookKey(book.id, `audio/${file}`), mp3);
      const out = { index: chapter.index, title: chapter.title, file, durationMs: Math.round(pcmDurationMs(pcm)), bytes: mp3.length };
      book.outputs.chapters = [...(book.outputs.chapters || []).filter((o) => o.index !== chapter.index), out].sort((a, b) => a.index - b.index);
      await saveBook(book);
      // AI SAVER: recorded lines are kept (not deleted), so re-recording after changing one
      // character's voice only pays for that character's lines. Deleting the book removes them.
    }

    await buildWholeBook(book, progress);
    book.phase = 'done';
    book.progress = { done: allSegs, total: allSegs, label: 'Finished' };
    await saveBook(book);
  });
}

// Finds chapter MP3s that are saved but not listed (for example from an
// earlier run with other chapters) so the whole book includes them.
async function adoptSavedChapters(book) {
  const files = await storage.listFiles(bookKey(book.id, 'audio'));
  const known = new Set((book.outputs.chapters || []).map((o) => o.index));
  for (const file of files) {
    const m = /^chapter-(\d{3})\.mp3$/.exec(file);
    if (!m) continue;
    const index = Number(m[1]) - 1;
    if (known.has(index) || !book.chapters[index]) continue;
    const data = await storage.get(bookKey(book.id, `audio/${file}`));
    if (!data) continue;
    // Chapters are saved at a steady 96 kbit/s, so size tells the length.
    book.outputs.chapters.push({ index, title: book.chapters[index].title, file, durationMs: Math.round((data.length * 8) / 96), bytes: data.length });
  }
  book.outputs.chapters.sort((a, b) => a.index - b.index);
}

async function buildWholeBook(book, progress) {
  book.outputs.chapters ||= [];
  await adoptSavedChapters(book);
  const parts = [];
  for (const o of book.outputs.chapters) {
    parts.push({ data: await storage.get(bookKey(book.id, `audio/${o.file}`)), durationMs: o.durationMs, title: o.title });
  }
  if (!parts.length) throw new Error('There are no recorded chapters to join yet.');
  const totalMs = parts.reduce((n, p) => n + p.durationMs, 0);
  if (parts.length > 1) {
    await progress({ label: 'Joining the chapters into one MP3…' });
    const full = await joinChapters(parts, { title: book.title, artist: book.author, format: 'mp3' });
    await storage.put(bookKey(book.id, 'audio/full-book.mp3'), full);
    book.outputs.full = { file: 'full-book.mp3', durationMs: totalMs, bytes: full.length };
  } else {
    book.outputs.full = null;
  }
  await progress({ label: 'Making the M4B audiobook file…' });
  const m4b = await joinChapters(parts, { title: book.title, artist: book.author, format: 'm4b' });
  await storage.put(bookKey(book.id, 'audio/full-book.m4b'), m4b);
  book.outputs.m4b = { file: 'full-book.m4b', durationMs: totalMs, bytes: m4b.length };
}

// "Combine all chapters": rebuild the whole-book files from every saved chapter.
export async function startCombine(book) {
  book.outputs ||= { chapters: [], full: null, m4b: null };
  return startJob(book, 'recording', async (progress) => {
    await progress({ done: 0, total: 1, label: 'Finding all saved chapters…' });
    await buildWholeBook(book, progress);
    book.phase = 'done';
    book.progress = { done: 1, total: 1, label: 'Finished' };
    await saveBook(book);
  });
}

export async function resume(book) {
  const phase = book.resumePhase;
  if (phase === 'recording' && (await loadScript(book.id))) return startRecording(book);
  if (book.settings) return startScript(book, book.settings);
  throw new Error('Nothing to resume. Choose your settings and start again.');
}

export { storage };
