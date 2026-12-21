export class HttpError extends Error {
  constructor(service, status, body) {
    let detail = body || '';
    try { const j = JSON.parse(body); detail = j.error?.message || j.detail?.message || j.detail || j.message || body; } catch { /* plain text */ }
    super(`${service} error ${status}: ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 300)}`);
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Retries rate limits (429) and server hiccups (5xx) with growing waits.
export async function withRetry(fn, tries = 6) {
  let wait = 2000;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (err.status === 429 && /per day|daily|quota/i.test(err.message)) {
        const wait = /retry in ([\dhms.]+)/i.exec(err.message)?.[1];
        throw Object.assign(new Error(`The voice service's daily limit is used up${wait ? ` (it resets in about ${wait})` : ''}. Everything recorded so far is saved; press Resume after that. ${err.message}`), { status: 429 });
      }
      const retryable = !err.status || err.status === 429 || err.status >= 500;
      if (!retryable || i >= tries) throw err;
      await sleep(wait + Math.random() * 1000);
      wait = Math.min(wait * 2, 60000);
    }
  }
}
