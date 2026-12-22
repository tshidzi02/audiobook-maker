// Small helper for talking to the server.
const PASSWORD_KEY = 'my-audiobook-password';

export const getPassword = () => localStorage.getItem(PASSWORD_KEY) || '';
export const setPassword = (p) => localStorage.setItem(PASSWORD_KEY, p);

// Recruiter demo link: /?demo=CODE signs straight in with the demo password.
(() => {
  const url = new URL(window.location.href);
  const code = url.searchParams.get('demo');
  if (!code) return;
  setPassword(code);
  url.searchParams.delete('demo');
  window.history.replaceState(null, '', url.pathname + url.search + url.hash);
})();

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { 'x-app-password': getPassword() };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`/api${path}`, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) throw new ApiError(data?.error || `Something went wrong (${res.status})`, res.status);
  return data;
}

// Audio players can't send headers, so the password goes in the link.
export function mediaUrl(path, extra = {}) {
  const params = new URLSearchParams(extra);
  const pw = getPassword();
  if (pw) params.set('key', pw);
  const q = params.toString();
  return `/api${path}${q ? `?${q}` : ''}`;
}

export function formatDuration(ms) {
  const total = Math.round((ms || 0) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatMinutes(words) {
  const mins = Math.max(1, Math.round(words / 150));
  if (mins < 60) return `about ${mins} min`;
  return `about ${Math.floor(mins / 60)}h ${mins % 60}m`;
}
