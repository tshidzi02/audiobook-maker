// AI SAVER: a simple monthly meter for everything sent to an AI service
// (script writing and voices). It counts characters, which is how voice
// services bill. Set MONTHLY_AI_CHARS in server/.env (0 = no limit).
import { config } from './config.js';
import { putJSON, getJSON } from './storage/index.js';

const month = () => new Date().toISOString().slice(0, 7);
const fileFor = (m) => `usage/${m}.json`;
let queue = Promise.resolve();

export class BudgetError extends Error {}

export async function usageThisMonth() {
  const m = month();
  const u = (await getJSON(fileFor(m)).catch(() => null)) || { month: m, script: 0, voice: 0 };
  return { ...u, total: (u.script || 0) + (u.voice || 0), limit: config.monthlyAiChars };
}

// Adds `chars` to this month's meter, or throws if that would go over the limit.
export function chargeChars(chars, kind, demo = false) {
  const job = queue.then(async () => {
    const u = await usageThisMonth();
    if (config.monthlyAiChars > 0 && u.total + chars > config.monthlyAiChars) {
      throw new BudgetError(`This month's AI limit (${config.monthlyAiChars.toLocaleString()} characters) is used up. ` +
        'Finished audio is safe; carry on next month or raise MONTHLY_AI_CHARS.');
    }
    if (demo) {
      const dm = (await getJSON(`usage/demo-${u.month}.json`).catch(() => null)) || { chars: 0 };
      if (config.demoMonthlyChars > 0 && dm.chars + chars > config.demoMonthlyChars) {
        throw new BudgetError("This month's demo allowance is used up. The finished sample audio is still there to listen to.");
      }
      dm.chars += chars;
      await putJSON(`usage/demo-${u.month}.json`, dm);
    }
    u[kind] = (u[kind] || 0) + chars;
    delete u.total; delete u.limit;
    await putJSON(fileFor(u.month), u);
  });
  queue = job.catch(() => {});
  return job;
}
