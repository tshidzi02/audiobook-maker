// One place that knows about every voice service.
// To add a new service: write a file like gemini.js that returns 24 kHz mono
// 16-bit PCM, then add it to PROVIDERS below.
import { config } from '../config.js';
import { GEMINI_VOICES, geminiSpeak } from './gemini.js';
import { elevenVoices, elevenSpeak } from './elevenlabs.js';
import { OPENAI_VOICES, openaiSpeak } from './openai.js';

export const SAMPLE_RATE = 24000;

export const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    note: '30 voices, follows acting directions, low cost',
    enabled: () => Boolean(config.geminiKey),
    voices: async () => GEMINI_VOICES,
    speak: ({ text, voice, style, parts }) => geminiSpeak({ text, voice, style, parts }),
  },
  openai: {
    label: 'OpenAI',
    note: '13 voices, follows acting directions, no daily limit (OpenAI retires this model on 6 Jan 2027)',
    enabled: () => Boolean(config.openaiKey),
    voices: async () => OPENAI_VOICES,
    speak: ({ text, voice, style }) => openaiSpeak({ text, voice, style }),
  },
  elevenlabs: {
    label: 'ElevenLabs',
    note: 'Most human-sounding, uses emotion tags, higher cost',
    enabled: () => Boolean(config.elevenKey),
    voices: () => elevenVoices(),
    speak: ({ text, voice, tags }) => elevenSpeak({ text, voice, tags }),
  },
};

// Narrator "people" you can pick. Each maps to a voice on each service
// plus a short acting direction.
export const PERSONAS = [
  {
    id: 'grace', name: 'Grace', gender: 'female', blurb: 'Warm and intimate. Great for novels and romance.',
    style: 'a warm, intimate audiobook narrator; gentle smile in the voice; unhurried pace',
    openai: 'marin', gemini: 'Sulafat', eleven: ['Alice', 'Sarah', 'Rachel', 'Matilda'],
  },
  {
    id: 'arthur', name: 'Arthur', gender: 'male', blurb: 'Deep, classic British storyteller. Fantasy and classics.',
    style: 'a deep, rich, classic British audiobook narrator; measured and theatrical when the story calls for it',
    openai: 'fable', gemini: 'Charon', eleven: ['George', 'Daniel', 'Brian'],
  },
  {
    id: 'maya', name: 'Maya', gender: 'female', blurb: 'Bright and youthful. Young adult and contemporary.',
    style: 'a bright, youthful, expressive narrator in her twenties; lively and emotionally open',
    openai: 'nova', gemini: 'Leda', eleven: ['Jessica', 'Lily', 'Laura'],
  },
  {
    id: 'marcus', name: 'Marcus', gender: 'male', blurb: 'Gravelly and tense. Thrillers, crime and noir.',
    style: 'a low, gravelly, noir narrator; tense and restrained, lets silences hang',
    openai: 'onyx', gemini: 'Algenib', eleven: ['Bill', 'Clyde', 'Callum', 'Adam'],
  },
  {
    id: 'thandi', name: 'Thandi', gender: 'female', blurb: 'Warm South African English accent. Memoir and literary fiction.',
    style: 'a warm narrator with a natural South African English accent; soulful and sincere',
    openai: 'sage', gemini: 'Despina', eleven: ['Charlotte', 'Sarah'],
  },
  {
    id: 'ollie', name: 'Ollie', gender: 'male', blurb: 'Playful and upbeat. Children\'s books and comedy.',
    style: 'a playful, upbeat storyteller reading to kids; big expressive reactions and fun character voices',
    openai: 'verse', gemini: 'Puck', eleven: ['Charlie', 'Liam', 'Will'],
  },
  {
    id: 'eleanor', name: 'Eleanor', gender: 'female', blurb: 'Calm and gentle. Literary fiction, poetry, bedtime.',
    style: 'a calm, gentle, mature narrator; soft and soothing, with careful pauses',
    openai: 'shimmer', gemini: 'Vindemiatrix', eleven: ['Matilda', 'Alice', 'Lily'],
  },
  {
    id: 'sam', name: 'Sam', gender: 'male', blurb: 'Relaxed and clear. Articles, non-fiction and news.',
    style: 'a relaxed, clear, conversational presenter explaining things to a friend',
    openai: 'cedar', gemini: 'Zubenelgenubi', eleven: ['Eric', 'Chris', 'Roger', 'Brian'],
  },
];

export function availableProviders() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, note: p.note, enabled: p.enabled() }));
}

export function pickProvider(requested) {
  if (requested && PROVIDERS[requested]?.enabled()) return requested;
  if (PROVIDERS[config.defaultProvider]?.enabled()) return config.defaultProvider;
  const first = Object.keys(PROVIDERS).find((id) => PROVIDERS[id].enabled());
  if (!first) throw new Error('No voice service is set up. Add GEMINI_API_KEY or ELEVENLABS_API_KEY to server/.env and restart the server.');
  return first;
}

export async function listVoices(provider) {
  return PROVIDERS[provider].voices();
}

export async function personaVoice(provider, personaId) {
  const persona = PERSONAS.find((p) => p.id === personaId) || PERSONAS[0];
  const voices = await listVoices(provider);
  let voice;
  if (provider === 'gemini') voice = voices.find((v) => v.id === persona.gemini);
  else if (provider === 'openai') voice = voices.find((v) => v.id === persona.openai);
  else {
    for (const name of persona.eleven) {
      voice = voices.find((v) => v.name.toLowerCase().startsWith(name.toLowerCase()));
      if (voice) break;
    }
    voice ||= voices.find((v) => v.gender === persona.gender) || voices[0];
  }
  if (!voice) throw new Error(`No voices available on ${provider}.`);
  return { persona, voice };
}

export function speak(provider, opts) {
  return PROVIDERS[provider].speak(opts);
}

// Pick a different voice for each character, matching gender, age and
// the "voice hint" words (e.g. "gravelly", "soft") where possible.
export async function castCharacters(provider, characters, narratorVoiceId, existing = {}) {
  const voices = await listVoices(provider);
  const used = new Map(); // voiceId -> times used
  used.set(narratorVoiceId, 100);
  for (const id of Object.values(existing)) used.set(id, (used.get(id) || 0) + 1);
  const cast = {};
  const sorted = [...characters].sort((a, b) => (b.lines || 0) - (a.lines || 0));
  for (const ch of sorted) {
    if (existing[ch.name] && voices.some((v) => v.id === existing[ch.name])) { cast[ch.name] = existing[ch.name]; continue; }
    const hint = `${ch.voiceHint || ''} ${ch.description || ''}`.toLowerCase();
    let best = null;
    let bestScore = -Infinity;
    for (const v of voices) {
      let score = 0;
      if (ch.gender && ch.gender !== 'unknown') score += v.gender === ch.gender ? 10 : v.gender === 'neutral' ? 2 : -20;
      if (ch.age === 'child' || ch.age === 'young') score += v.age === 'young' ? 4 : v.age === 'old' ? -4 : 0;
      if (ch.age === 'old') score += v.age === 'old' ? 4 : v.age === 'young' ? -4 : 0;
      for (const word of (v.tone || '').split(/[\s,]+/)) if (word.length > 3 && hint.includes(word)) score += 3;
      score -= (used.get(v.id) || 0) * 6; // spread voices around
      if (score > bestScore) { bestScore = score; best = v; }
    }
    if (best) {
      cast[ch.name] = best.id;
      used.set(best.id, (used.get(best.id) || 0) + 1);
    }
  }
  return cast;
}
