// OpenAI text-to-speech. Returns raw PCM: 24 kHz, mono, 16-bit.
// Note: OpenAI says gpt-4o-mini-tts shuts down on 6 January 2027.
import { config } from '../config.js';
import { withRetry, HttpError } from './retry.js';

export const OPENAI_VOICES = [
  ['marin', 'female', 'natural warm'], ['cedar', 'male', 'natural relaxed'], ['coral', 'female', 'warm friendly'],
  ['nova', 'female', 'bright youthful'], ['shimmer', 'female', 'soft gentle'], ['sage', 'female', 'calm mature'],
  ['alloy', 'neutral', 'even clear'], ['ash', 'male', 'clear firm'], ['ballad', 'male', 'smooth expressive'],
  ['echo', 'male', 'even steady'], ['fable', 'male', 'storyteller british'], ['onyx', 'male', 'deep gravelly'],
  ['verse', 'male', 'lively expressive'],
].map(([name, gender, tone]) => ({ id: name, name: name[0].toUpperCase() + name.slice(1), gender, tone, age: /youthful|lively/.test(tone) ? 'young' : /mature|deep/.test(tone) ? 'old' : 'adult' }));

export async function openaiSpeak({ text, voice, style }) {
  if (!config.openaiKey) throw new Error('OPENAI_API_KEY is missing in server/.env');
  const body = { model: config.openaiTtsModel, voice, input: text.slice(0, 4000), response_format: 'pcm' };
  if (style) body.instructions = style;
  return withRetry(async () => {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.openaiKey}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new HttpError('OpenAI', res.status, await res.text());
    return Buffer.from(await res.arrayBuffer());
  });
}
