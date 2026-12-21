// Google Gemini text-to-speech (Interactions API).
// Returns raw PCM: 24 kHz, mono, 16-bit little-endian.
import { config } from '../config.js';
import { withRetry, HttpError } from './retry.js';

// The 30 built-in Gemini voices. "tone" comes from Google's docs;
// gender is approximate and only used to cast characters.
export const GEMINI_VOICES = [
  ['Zephyr', 'female', 'bright'], ['Puck', 'male', 'upbeat'], ['Charon', 'male', 'informative'],
  ['Kore', 'female', 'firm'], ['Fenrir', 'male', 'excitable'], ['Leda', 'female', 'youthful'],
  ['Orus', 'male', 'firm'], ['Aoede', 'female', 'breezy'], ['Callirrhoe', 'female', 'easy-going'],
  ['Autonoe', 'female', 'bright'], ['Enceladus', 'male', 'breathy'], ['Iapetus', 'male', 'clear'],
  ['Umbriel', 'male', 'easy-going'], ['Algieba', 'male', 'smooth'], ['Despina', 'female', 'smooth'],
  ['Erinome', 'female', 'clear'], ['Algenib', 'male', 'gravelly'], ['Rasalgethi', 'male', 'informative'],
  ['Laomedeia', 'female', 'upbeat'], ['Achernar', 'female', 'soft'], ['Alnilam', 'male', 'firm'],
  ['Schedar', 'male', 'even'], ['Gacrux', 'female', 'mature'], ['Pulcherrima', 'female', 'forward'],
  ['Achird', 'male', 'friendly'], ['Zubenelgenubi', 'male', 'casual'], ['Vindemiatrix', 'female', 'gentle'],
  ['Sadachbia', 'male', 'lively'], ['Sadaltager', 'male', 'knowledgeable'], ['Sulafat', 'female', 'warm'],
].map(([name, gender, tone]) => ({ id: name, name, gender, tone, age: tone === 'mature' ? 'old' : tone === 'youthful' ? 'young' : 'adult' }));

function wavToPcm(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF') return buf;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'data') return buf.subarray(offset + 8, Math.min(buf.length, offset + 8 + size));
    offset += 8 + size + (size % 2);
  }
  return buf.subarray(44);
}

function textPart(text, style) {
  const content = { type: 'text', text };
  if (style) content.annotations = [{ type: 'speech_metadata', style }];
  return content;
}

async function callGemini(content, voice, label) {
  const body = {
    model: config.geminiModel,
    input: [{ type: 'user_input', content }],
    response_format: { type: 'audio' },
    generation_config: { speech_config: [{ voice }] },
  };
  return withRetry(async () => {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.geminiKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new HttpError('Gemini', res.status, await res.text());
    const json = await res.json();
    const audio = (json.steps || [])
      .filter((s) => s.type === 'model_output')
      .flatMap((s) => s.content || [])
      .filter((c) => c.type === 'audio' && c.data)
      .pop() || json.output_audio;
    if (!audio?.data) throw new Error('Gemini returned no audio for: ' + label.slice(0, 60));
    return wavToPcm(Buffer.from(audio.data, 'base64'));
  });
}

// One request can hold several lines ("parts"), each with its own acting
// direction. That keeps us far below Gemini's requests-per-day limit.
export async function geminiSpeak({ text, voice, style, parts }) {
  if (!config.geminiKey) throw new Error('GEMINI_API_KEY is missing in server/.env');
  if (!parts || parts.length <= 1) {
    const p = parts?.[0] || { text, style };
    return callGemini([textPart(p.text, p.style)], voice, p.text);
  }
  try {
    return await callGemini(parts.map((p) => textPart(p.text, p.style)), voice, parts[0].text);
  } catch (err) {
    if (err.status !== 400) throw err;
    // This model only takes one text block: send the lines together instead.
    const joined = parts.map((p) => p.text).join('\n\n');
    const styles = [...new Set(parts.map((p) => p.style).filter(Boolean))];
    return callGemini([textPart(joined, styles[0] || '')], voice, joined);
  }
}
