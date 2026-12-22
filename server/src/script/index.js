// Turns chapter text into a "performance script": a list of lines, each with
// who speaks it, how to say it, and how long to pause afterwards.
import Anthropic from '@anthropic-ai/sdk';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { storage, putJSON, getJSON } from '../storage/index.js';
import { chargeChars } from '../budget.js';

const CHUNK_CHARS = 8000;
const MAX_SEGMENT = 700;
export const NARRATOR = 'Narrator';

// ---------- shared helpers ----------
export function splitParagraphs(text) {
  return text.split(/\n{2,}/).map((p) => p.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
}

export function chunkText(text, size = CHUNK_CHARS) {
  const chunks = [];
  let buf = '';
  for (const p of splitParagraphs(text)) {
    if (buf && buf.length + p.length > size) { chunks.push(buf); buf = ''; }
    buf += (buf ? '\n\n' : '') + p;
  }
  if (buf) chunks.push(buf);
  return chunks;
}

// Long lines are split at sentence ends so each voice request stays short.
export function splitLong(text, max = MAX_SEGMENT) {
  if (text.length <= max) return [text];
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+["”’)]*|$)\s*/g) || [text];
  const out = [];
  let buf = '';
  for (const s of sentences) {
    if (buf && buf.length + s.length > max) { out.push(buf.trim()); buf = ''; }
    buf += s;
  }
  if (buf.trim()) out.push(buf.trim());
  return out.flatMap((part) => (part.length > max * 2 ? part.match(new RegExp(`.{1,${max}}(\\s|$)`, 'g')) : [part])).map((s) => s.trim()).filter(Boolean);
}

function isSceneBreak(p) {
  return /^(\*\s*){3,}$|^(#|~|-|•|\s){3,}$/.test(p.trim());
}

// ---------- 1. Classic narrator (no AI director needed) ----------
export function classicSegments(text) {
  const segs = [];
  for (const p of splitParagraphs(text)) {
    if (isSceneBreak(p)) { if (segs.length) segs[segs.length - 1].pauseAfterMs = 1800; continue; }
    const parts = splitLong(p);
    parts.forEach((part, i) => segs.push({
      speaker: NARRATOR, text: part, style: '', tags: [],
      pauseAfterMs: i === parts.length - 1 ? 650 : 250,
    }));
  }
  return segs;
}

// ---------- 2. Built-in guesser (used when there is no Claude key) ----------
const SAID = '(?:said|asked|replied|whispered|shouted|cried|called|muttered|answered|yelled|added|snapped|laughed|sighed|murmured|told|insisted|demanded|exclaimed)';
const NAME = "([A-Z][a-z]+(?: [A-Z][a-z]+)?)";
const AFTER_RE = new RegExp(`^[,\\s]*${SAID}\\s+${NAME}|^[,\\s]*${NAME}\\s+${SAID}`);
const BEFORE_RE = new RegExp(`${NAME}\\s+${SAID}[^.!?"“]*[,:]?\\s*$`);
const NOT_NAMES = new Set(['He', 'She', 'They', 'It', 'I', 'We', 'You', 'His', 'Her', 'The', 'Then', 'And', 'But']);

export function guessSegments(text, characterCounts) {
  const segs = [];
  let lastSpeaker = null;
  let otherSpeaker = null;
  for (const p of splitParagraphs(text)) {
    if (isSceneBreak(p)) { if (segs.length) segs[segs.length - 1].pauseAfterMs = 1800; continue; }
    const pieces = p.split(/(“[^”]+”|"[^"]+")/).filter((s) => s.trim());
    const hasQuote = pieces.some((s) => /^[“"]/.test(s));
    let speaker = null;
    if (hasQuote) {
      for (let i = 0; i < pieces.length; i++) {
        if (/^[“"]/.test(pieces[i])) continue;
        const m = (i > 0 ? AFTER_RE.exec(pieces[i]) : null) || BEFORE_RE.exec(pieces[i]);
        const name = m && (m[1] || m[2]);
        if (name && !NOT_NAMES.has(name.split(' ')[0])) { speaker = name; break; }
      }
      if (!speaker) speaker = otherSpeaker && otherSpeaker !== lastSpeaker ? otherSpeaker : lastSpeaker;
      if (speaker && speaker !== lastSpeaker) { otherSpeaker = lastSpeaker; lastSpeaker = speaker; }
    }
    pieces.forEach((piece, i) => {
      const quoted = /^[“"]/.test(piece);
      const clean = piece.replace(/^[“"]|[”"]$/g, '').trim();
      if (!clean) return;
      const who = quoted ? speaker || 'Unknown Speaker' : NARRATOR;
      if (quoted) characterCounts.set(who, (characterCounts.get(who) || 0) + 1);
      for (const part of splitLong(clean)) {
        segs.push({ speaker: who, text: part, style: quoted ? 'natural, in character' : '', tags: [], pauseAfterMs: i === pieces.length - 1 ? 600 : 220 });
      }
    });
  }
  return segs;
}

// ---------- 3. Claude as the director ----------
const SYSTEM_PROMPT = `You are the director of a professional full-cast audiobook. You receive a passage of a book or article and turn it into a performance script that voice actors will read aloud.

Rules:
1. Cover EVERY word of the passage, in order, word for word. Never summarise, skip, reorder or add words. You may only remove things a listener should not hear: page numbers, running headers, footnote markers, broken hyphenation from PDFs, and the quotation marks around dialogue.
2. Split the passage into segments. Narration goes to the speaker "Narrator". Spoken dialogue goes to the character who says it. Dialogue tags such as "she said quietly" stay with the Narrator as their own short segment. A character's inner thoughts (often in italics) go to that character.
3. Keep narration segments to about one paragraph, at most around 600 characters.
4. Use one consistent name per character. Reuse the names from the known-characters list when it is the same person. Give unnamed speakers a short descriptive name such as "Old Woman" or "Guard". Only list characters in newCharacters if they are not already known and they speak in this passage.
5. "style" is a short acting direction for this exact line: emotion, energy, pace and volume, e.g. "hushed and frightened, quick", "dry and sarcastic", "slowing down, ominous". Narration should follow the mood of the scene too (tension, humour, sadness) so the audio never sounds flat. Keep it under 15 words.
6. "tags" are 0 to 2 short sound cues used only when clearly right for the line, chosen from: whispers, shouts, laughs, chuckles, sighs, gasps, crying, sobbing, excited, nervous, angry, sad, sarcastic, curious, calm, tired, scared, happy.
7. "pauseAfterMs" is the silence after the segment: 150-350 between quick lines of dialogue, 500-800 at the end of a paragraph, 900-1300 for a dramatic beat, 1500-2500 at a scene break.
8. For non-fiction and articles almost everything is Narrator; only direct quotes from named people become characters.
9. In "description" describe the character's personality and how they talk (accent, age, mood) in under 20 words. In "voiceHint" give 2-4 words about their voice, like "deep gravelly older" or "light youthful bright".`;

const SCHEMA = {
  type: 'object',
  properties: {
    newCharacters: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          gender: { type: 'string', enum: ['male', 'female', 'unknown'] },
          age: { type: 'string', enum: ['child', 'young', 'adult', 'old'] },
          description: { type: 'string' },
          voiceHint: { type: 'string' },
        },
        required: ['name', 'gender', 'age', 'description', 'voiceHint'],
        additionalProperties: false,
      },
    },
    segments: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          speaker: { type: 'string' },
          text: { type: 'string' },
          style: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          pauseAfterMs: { type: 'integer' },
        },
        required: ['speaker', 'text', 'style', 'tags', 'pauseAfterMs'],
        additionalProperties: false,
      },
    },
  },
  required: ['newCharacters', 'segments'],
  additionalProperties: false,
};

let client = null;
function claude() {
  client ||= new Anthropic({ apiKey: config.anthropicKey });
  return client;
}

// Which AI writes the script: Claude (Anthropic) or OpenAI.
// DIRECTOR_PROVIDER=auto uses whichever key you have, Claude first.
export function directorName() {
  const want = config.directorProvider;
  if (want === 'openai') return config.openaiKey ? 'openai' : null;
  if (want === 'anthropic' || want === 'claude') return config.anthropicKey ? 'anthropic' : null;
  if (want === 'none' || want === 'off') return null;
  if (config.anthropicKey) return 'anthropic';
  if (config.openaiKey) return 'openai';
  return null;
}

export function directorAvailable() {
  return Boolean(directorName());
}

export function directorLabel() {
  const name = directorName();
  if (name === 'anthropic') return `Claude (${config.scriptModel})`;
  if (name === 'openai') return `OpenAI (${config.openaiDirectorModel})`;
  return '';
}

function checkCoverage(parsed, text) {
  // Safety net: if lines went missing, don't trust this result.
  const covered = parsed.segments.reduce((n, s) => n + s.text.length, 0);
  if (covered < text.replace(/["“”]/g, '').length * 0.85) throw new Error('The director skipped part of the text.');
  return parsed;
}

async function directWithOpenAI(userText, text) {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.openaiKey}` },
    body: JSON.stringify({
      model: config.openaiDirectorModel,
      instructions: SYSTEM_PROMPT,
      input: userText,
      max_output_tokens: 12000,
      text: { format: { type: 'json_schema', name: 'performance_script', schema: SCHEMA, strict: true } },
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    let msg = body;
    try { msg = JSON.parse(body).error?.message || body; } catch { /* plain text */ }
    throw new Error(`OpenAI error ${res.status}: ${String(msg).slice(0, 300)}`);
  }
  const json = JSON.parse(body);
  if (json.status === 'incomplete') throw new Error(`OpenAI stopped early (${json.incomplete_details?.reason || 'incomplete'}).`);
  const parts = (json.output || []).filter((o) => o.type === 'message').flatMap((o) => o.content || []);
  const refusal = parts.find((c) => c.type === 'refusal');
  if (refusal) throw new Error('The director declined this passage.');
  const out = json.output_text || parts.filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  return checkCoverage(JSON.parse(out), text);
}

// AI SAVER: a passage that was already directed (same book, chapter and text) is reused for free,
// e.g. when you re-make a book in another mode or with other voices.
export async function directChunk(args) {
  const name = directorName();
  const model = name === 'openai' ? config.openaiDirectorModel : config.scriptModel;
  const key = `cache/script/${crypto.createHash('sha256').update(JSON.stringify([name, model, args.bookTitle, args.chapterTitle, args.text])).digest('hex')}.json`;
  const saved = await getJSON(key).catch(() => null);
  if (saved?.segments) return saved;
  await chargeChars(args.text.length, 'script', Boolean(args.demo));
  const result = await directFresh(args);
  await putJSON(key, result).catch(() => {});
  return result;
}

async function directFresh({ bookTitle, chapterTitle, text, knownCharacters }) {
  const known = knownCharacters.length
    ? knownCharacters.map((c) => `- ${c.name} (${c.gender}, ${c.age}): ${c.description}`).join('\n')
    : '(none yet)';
  const userText = `Book: ${bookTitle}\nChapter: ${chapterTitle}\n\nKnown characters:\n${known}\n\n<passage>\n${text}\n</passage>`;
  if (directorName() === 'openai') return directWithOpenAI(userText, text);
  // AI SAVER: no "thinking" tokens, no fallback to bigger models, and a tighter output limit
  // (an 8,000-character passage needs roughly 4,000 output tokens).
  const stream = claude().messages.stream({
    model: config.scriptModel,
    max_tokens: 12000,
    output_config: { format: { type: 'json_schema', schema: SCHEMA } },
    system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: userText }],
  });
  const message = await stream.finalMessage();
  if (message.stop_reason === 'refusal') throw new Error('The director declined this passage.');
  if (message.stop_reason === 'max_tokens') throw new Error('The director ran out of room on this passage.');
  const out = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return checkCoverage(JSON.parse(out), text);
}

export function normaliseSegments(segments) {
  const out = [];
  for (const s of segments) {
    const text = String(s.text || '').trim();
    if (!text) continue;
    const pause = Math.max(100, Math.min(3000, Number(s.pauseAfterMs) || 500));
    const parts = splitLong(text);
    parts.forEach((part, i) => out.push({
      speaker: (s.speaker || NARRATOR).trim() || NARRATOR,
      text: part,
      style: String(s.style || '').slice(0, 160),
      tags: Array.isArray(s.tags) ? s.tags.slice(0, 2).map(String) : [],
      pauseAfterMs: i === parts.length - 1 ? pause : 200,
    }));
  }
  return out;
}

// Runs a list of async jobs, a few at a time.
export async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}
