// ElevenLabs text-to-speech. Returns raw PCM: 24 kHz, mono, 16-bit.
import { config } from '../config.js';
import { withRetry, HttpError } from './retry.js';

let voiceCache = null;
let voiceCacheAt = 0;

export async function elevenVoices() {
  if (!config.elevenKey) return [];
  if (voiceCache && Date.now() - voiceCacheAt < 10 * 60 * 1000) return voiceCache;
  const res = await fetch('https://api.elevenlabs.io/v1/voices', { headers: { 'xi-api-key': config.elevenKey } });
  if (!res.ok) throw new HttpError('ElevenLabs', res.status, await res.text());
  const json = await res.json();
  voiceCache = (json.voices || []).map((v) => {
    const l = v.labels || {};
    const ageRaw = (l.age || '').toLowerCase();
    return {
      id: v.voice_id,
      name: v.name,
      gender: (l.gender || '').toLowerCase().startsWith('f') ? 'female' : (l.gender || '').toLowerCase().startsWith('m') ? 'male' : 'neutral',
      age: /young|child|teen/.test(ageRaw) ? 'young' : /old/.test(ageRaw) ? 'old' : 'adult',
      tone: [l.description, l.descriptive, l.accent, l.use_case || l['use case']].filter(Boolean).join(', ').toLowerCase(),
      accent: l.accent || '',
    };
  });
  voiceCacheAt = Date.now();
  return voiceCache;
}

// Turns a delivery note like "whispering, scared" into ElevenLabs audio tags.
function toTags(tags = []) {
  return tags
    .map((t) => String(t).replace(/[[\]]/g, '').trim())
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => `[${t}]`)
    .join(' ');
}

export async function elevenSpeak({ text, voice, tags }) {
  if (!config.elevenKey) throw new Error('ELEVENLABS_API_KEY is missing in server/.env');
  const prefix = toTags(tags);
  const body = { text: prefix ? `${prefix} ${text}` : text, model_id: config.elevenModel };
  return withRetry(async () => {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=pcm_24000`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': config.elevenKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new HttpError('ElevenLabs', res.status, await res.text());
    return Buffer.from(await res.arrayBuffer());
  });
}
