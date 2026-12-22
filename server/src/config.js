import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const env = (name, fallback = '') => (process.env[name] ?? '').trim() || fallback;

export const config = {
  port: Number(env('PORT', '8790')),
  appPassword: env('APP_PASSWORD'),
  // Recruiter demo: a second password that only sees its own sample books, makes previews only,
  // and has its own small monthly limit. Set by install-recruiter-demos.ps1.
  demoPassword: env('DEMO_PASSWORD'),
  demoMonthlyChars: Number(env('DEMO_MONTHLY_AI_CHARS', '40000')),
  geminiKey: env('GEMINI_API_KEY'),
  geminiModel: env('GEMINI_TTS_MODEL', 'gemini-3.8-flash-tts'),
  elevenKey: env('ELEVENLABS_API_KEY'),
  elevenModel: env('ELEVENLABS_MODEL', 'eleven_v4'),
  anthropicKey: env('ANTHROPIC_API_KEY'),
  // AI SAVER: cheapest Claude writes the script (was Opus, the most expensive model)
  scriptModel: env('SCRIPT_MODEL', 'claude-haiku-5-5'),
  openaiKey: env('OPENAI_API_KEY'),
  openaiTtsModel: env('OPENAI_TTS_MODEL', 'gpt-4o-mini-tts'),
  openaiDirectorModel: env('OPENAI_DIRECTOR_MODEL', 'gpt-4o-mini'),
  // AI SAVER: hard monthly limit on characters sent to AI (script + voices). 0 = no limit.
  monthlyAiChars: Number(env('MONTHLY_AI_CHARS', '300000')),
  directorProvider: env('DIRECTOR_PROVIDER', 'auto').toLowerCase(),
  defaultProvider: env('DEFAULT_TTS_PROVIDER', 'gemini'),
  storageBucket: env('STORAGE_BUCKET'),
  dataDir: path.resolve(here, '..', 'data'),
  clientDist: path.resolve(here, '..', '..', 'client', 'dist'),
};

export const APP_VERSION = '1.0.10';
