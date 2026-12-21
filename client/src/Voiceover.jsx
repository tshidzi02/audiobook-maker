// Video voiceover page. Separate from the audiobooks: it records a script
// split into "Part" headings, with no chapter titles read out, and lines
// every part up with its start time in the video.
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, mediaUrl } from './api.js';
import './voiceover.css';

const WORDS_PER_SEC = 2.5; // a rough guide for a calm voiceover

function fmt(ms) {
  if (ms == null) return '';
  const t = Math.max(0, Math.round(ms / 100) / 10);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1).replace(/\.0$/, '')}`;
}
const words = (t) => (t || '').split(/\s+/).filter(Boolean).length;

export default function Voiceover({ config }) {
  const [projects, setProjects] = useState([]);
  const [openId, setOpenId] = useState(null);

  const refresh = useCallback(() => api('/voiceover').then(setProjects).catch(() => {}), []);
  useEffect(() => { refresh(); }, [refresh]);

  return (
    <div className="vo">
      <h1>🎬 Video voiceover</h1>
      <p className="muted">
        For narrating a video. Each <b>Part</b> becomes its own clip with <b>no chapter title read out</b> and no silence at the start.
        Put the time each part starts in its heading (<code>Part 3 | 0:26</code>) and you also get <b>one full track already lined up with the video</b>.
        Your audiobooks are not affected.
      </p>

      <div className="vo-tabs">
        <button className={`chip ${openId === null ? 'on' : ''}`} onClick={() => setOpenId(null)}>+ New voiceover</button>
        {projects.map((p) => (
          <button key={p.id} className={`chip ${openId === p.id ? 'on' : ''}`} onClick={() => setOpenId(p.id)}>
            {p.title} <span className={`dot dot-${p.status === 'done' ? 'done' : p.status === 'error' ? 'error' : p.status === 'recording' || p.status === 'joining' ? 'recording' : 'new'}`} />
          </button>
        ))}
      </div>

      {openId === null
        ? <NewVoiceover config={config} onCreated={(p) => { refresh(); setOpenId(p.id); }} />
        : <Project key={openId} id={openId} onChanged={refresh} onDeleted={() => { setOpenId(null); refresh(); }} />}
    </div>
  );
}

// ---------------- new ----------------
function NewVoiceover({ config, onCreated }) {
  const enabled = config.providers.filter((p) => p.enabled);
  const [title, setTitle] = useState('');
  const [script, setScript] = useState('');
  const [provider, setProvider] = useState(config.defaultProvider || enabled[0]?.id || '');
  const [narrator, setNarrator] = useState(config.personas.find((p) => p.id === 'thandi')?.id || config.personas[0]?.id);
  const [videoLength, setVideoLength] = useState('');
  const [fit, setFit] = useState(true);
  const [parts, setParts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef();

  // Ask the server how it reads the script, so the check matches what gets recorded.
  useEffect(() => {
    if (!script.trim()) { setParts([]); return undefined; }
    const t = setTimeout(() => api('/voiceover/preview', { method: 'POST', body: { script } }).then(setParts).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [script]);

  const videoMs = parseClock(videoLength);
  const rows = parts.map((p, i) => {
    const est = (words(p.text) / WORDS_PER_SEC) * 1000;
    const next = i + 1 < parts.length ? parts[i + 1].startMs : videoMs;
    const room = p.startMs != null && next != null ? next - p.startMs : null;
    return { ...p, est, room, tight: room != null && est > room * (fit ? 1.12 : 1) };
  });
  const timed = parts.filter((p) => p.startMs != null).length;

  async function openFile(file) {
    if (!file) return;
    setScript(await file.text());
    if (!title) setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
  }

  async function start() {
    setError(''); setBusy(true);
    try {
      onCreated(await api('/voiceover', { method: 'POST', body: { title, script, provider, narrator, videoLength, fit } }));
    } catch (err) { setError(err.message); }
    setBusy(false);
  }

  return (
    <div className="vo-card">
      <label className="field">Name
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. GlowSquare vendor guide" />
      </label>

      <label className="field">Script
        <textarea rows={12} value={script} onChange={(e) => setScript(e.target.value)}
          placeholder={'Part 1 | 0:00\nWelcome to GlowSquare...\n\nPart 2 | 0:10\nRight now, we\'re giving...'} />
      </label>
      <div className="row">
        <button onClick={() => fileRef.current.click()}>Open a .txt file</button>
        <input ref={fileRef} type="file" accept=".txt,.md,text/plain" hidden onChange={(e) => openFile(e.target.files[0])} />
        {parts.length > 0 && <span className="muted small">{parts.length} parts · {timed} with a start time</span>}
      </div>

      {rows.length > 0 && (
        <div className="vo-table-wrap">
          <table className="vo-table">
            <thead><tr><th>Part</th><th>Starts</th><th>Slot</th><th>Spoken (approx.)</th><th>Words</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className={r.tight ? 'warn' : ''}>
                  <td>{r.label}</td>
                  <td>{r.startMs != null ? fmt(r.startMs) : <span className="muted">after the last part</span>}</td>
                  <td>{r.room != null ? `${(r.room / 1000).toFixed(0)}s` : '—'}</td>
                  <td>{(r.est / 1000).toFixed(0)}s {r.tight && <span className="vo-flag">probably too long</span>}</td>
                  <td className="muted">{r.text.slice(0, 70)}{r.text.length > 70 ? '…' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="vo-grid">
        <label className="field">Voice service
          <select value={provider} onChange={(e) => setProvider(e.target.value)}>
            {enabled.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        <label className="field">Narrator
          <div className="row" style={{ margin: 0 }}>
            <select value={narrator} onChange={(e) => setNarrator(e.target.value)}>
              {config.personas.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.blurb}</option>)}
            </select>
            {provider && <PlayButton src={mediaUrl('/voices/preview', { provider, persona: narrator })} />}
          </div>
        </label>
        <label className="field">Video length (optional)
          <input value={videoLength} onChange={(e) => setVideoLength(e.target.value)} placeholder="e.g. 8:42" style={{ maxWidth: 140 }} />
        </label>
      </div>
      <label className="row small">
        <input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} style={{ width: 'auto' }} />
        If a part is too long for its slot, speed it up a little (up to 12%) so it still fits
      </label>

      {error && <p className="banner warn">{error}</p>}
      <button className="primary big" disabled={busy || !parts.length || !provider} onClick={start}>
        {busy ? 'Starting…' : `Record ${parts.length || ''} parts`}
      </button>
    </div>
  );
}

function parseClock(text) {
  const m = /(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)/.exec(text || '');
  return m ? ((Number(m[1] || 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 : null;
}

// ---------------- one voiceover ----------------
function Project({ id, onChanged, onDeleted }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0); // makes players reload after a redo

  const load = useCallback(() => api(`/voiceover/${id}`).then((x) => { setP(x); return x; }).catch((e) => setError(e.message)), [id]);
  useEffect(() => { load(); }, [load]);

  const busy = p && (p.status === 'recording' || p.status === 'joining');
  useEffect(() => {
    if (!busy) return undefined;
    const t = setInterval(async () => {
      const x = await load();
      if (x && x.status !== 'recording' && x.status !== 'joining') { setVersion((v) => v + 1); onChanged(); }
    }, 2000);
    return () => clearInterval(t);
  }, [busy, load, onChanged]);

  if (!p) return error ? <p className="banner warn">{error}</p> : <div className="spinner" />;

  const done = p.parts.filter((x) => x.status === 'done').length;
  const late = p.parts.filter((x) => x.lateMs > 300).length;
  const over = p.parts.filter((x) => x.overMs > 300).length;
  const act = async (path) => { setError(''); try { await api(`/voiceover/${id}/${path}`, { method: 'POST' }); await load(); onChanged(); } catch (e) { setError(e.message); } };

  return (
    <div className="vo-card">
      <div className="row">
        <h2 className="grow" style={{ margin: 0 }}>{p.title}</h2>
        {busy && <button onClick={() => act('stop')}>Stop</button>}
        {(p.status === 'stopped' || p.status === 'error') && <button className="primary" onClick={() => act('resume')}>Resume</button>}
        <button className="danger" onClick={async () => { if (window.confirm('Delete this voiceover and its audio?')) { await api(`/voiceover/${id}`, { method: 'DELETE' }); onDeleted(); } }}>Delete</button>
      </div>

      {busy && (
        <div className="vo-progress">
          <div className="vo-bar"><div style={{ width: `${Math.round((done / p.parts.length) * 100)}%` }} /></div>
          <span className="small muted">{p.status === 'joining' ? 'Lining the parts up with the video…' : `Recording part ${Math.min(done + 1, p.parts.length)} of ${p.parts.length}…`}</span>
        </div>
      )}
      {p.status === 'stopped' && <p className="banner info small">Stopped. Parts already recorded are kept; press Resume to finish.</p>}
      {(p.error || error) && <p className="banner warn small">{error || p.error}</p>}

      {p.status === 'done' && p.full && (
        <div className="vo-full">
          <div>
            <strong>Full voiceover · {fmt(p.full.durationMs)}</strong>
            <p className="small muted" style={{ margin: '.2rem 0 .6rem' }}>
              Already lined up with the video: in Canva, put this at <b>0:00</b> under the video and mute the video's own sound.
            </p>
            <audio key={`full-${version}`} controls preload="none" src={mediaUrl(`/voiceover/${id}/audio/${p.full.file}`, { v: version })} />
          </div>
          <div className="vo-downloads">
            <a className="button primary" href={mediaUrl(`/voiceover/${id}/audio/${p.full.file}`, { download: 1, v: version })}>⬇ Full track (MP3)</a>
            <a className="button" href={mediaUrl(`/voiceover/${id}/zip`, { v: version })}>⬇ All parts + cue sheet (ZIP)</a>
          </div>
        </div>
      )}
      {p.status === 'done' && (late > 0 || over > 0) && (
        <p className="banner warn small">
          {over} part{over === 1 ? '' : 's'} still run{over === 1 ? 's' : ''} past the next part's start. Press <b>Edit</b> on the orange rows, shorten the words, and press <b>Save &amp; record again</b>.
        </p>
      )}

      <div className="vo-table-wrap">
        <table className="vo-table">
          <thead><tr><th>Part</th><th>Starts</th><th>Length</th><th>Fit</th><th></th></tr></thead>
          <tbody>
            {p.parts.map((part, i) => <PartRow key={i} id={id} n={i + 1} part={part} locked={busy} version={version}
              onSaved={async () => { await load(); onChanged(); }} onError={setError} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function PartRow({ id, n, part, locked, version, onSaved, onError }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(part.text);
  const [start, setStart] = useState(part.startMs != null ? fmt(part.startMs) : '');
  const [saving, setSaving] = useState(false);
  const file = `part-${String(n).padStart(2, '0')}.mp3`;
  const problem = part.overMs > 300 || part.lateMs > 300;

  let fitNote = '';
  if (part.status !== 'done') fitNote = part.status === 'recording' ? 'recording…' : 'waiting';
  else if (part.placedMs == null) fitNote = '';
  else if (problem) fitNote = `${part.lateMs > 300 ? `starts ${(part.lateMs / 1000).toFixed(1)}s late` : ''}${part.lateMs > 300 && part.overMs > 300 ? ', ' : ''}${part.overMs > 300 ? `${(part.overMs / 1000).toFixed(1)}s too long` : ''}`;
  else fitNote = part.speed > 1.005 ? `✓ fits (sped up ${Math.round((part.speed - 1) * 100)}%)` : '✓ fits';

  async function save() {
    setSaving(true); onError('');
    try {
      await api(`/voiceover/${id}/parts/${n}`, { method: 'POST', body: { text, start, rerecord: true } });
      setEditing(false);
      await onSaved();
    } catch (e) { onError(e.message); }
    setSaving(false);
  }

  return (
    <>
      <tr className={problem ? 'warn' : ''}>
        <td><strong>{part.label}</strong><div className="small muted vo-text">{part.text}</div></td>
        <td>{fmt(part.placedMs ?? part.startMs)}</td>
        <td>{part.clipMs ? `${(part.clipMs / 1000).toFixed(1)}s` : ''}</td>
        <td className="small">{fitNote}</td>
        <td><div className="vo-actions">
          {part.status === 'done' && part.clipMs && <PlayButton src={mediaUrl(`/voiceover/${id}/audio/${file}`, { v: version })} />}
          {part.status === 'done' && part.clipMs && <a className="button" title="Download this part" href={mediaUrl(`/voiceover/${id}/audio/${file}`, { download: 1, v: version })}>⬇</a>}
          <button disabled={locked} onClick={() => { setText(part.text); setStart(part.startMs != null ? fmt(part.startMs) : ''); setEditing(!editing); }}>{editing ? 'Close' : 'Edit'}</button>
        </div></td>
      </tr>
      {editing && (
        <tr className="vo-edit">
          <td colSpan={5}>
            <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="row">
              <label className="small muted">Starts at <input value={start} onChange={(e) => setStart(e.target.value)} style={{ width: 90 }} /></label>
              <span className="small muted grow">{words(text)} words · about {Math.round(words(text) / WORDS_PER_SEC)}s</span>
              <button className="primary" disabled={saving || locked} onClick={save}>{saving ? 'Saving…' : 'Save & record again'}</button>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

// ▶ / ■ button; only one plays at a time.
let current = null;
function PlayButton({ src }) {
  const [state, setState] = useState('idle');
  const ref = useRef(null);
  useEffect(() => () => ref.current?.pause(), []);
  const click = () => {
    if (state === 'playing' || state === 'loading') { ref.current?.pause(); setState('idle'); return; }
    current?.pause();
    const a = new Audio(src);
    ref.current = a; current = a;
    setState('loading');
    a.onplaying = () => setState('playing');
    a.onended = () => setState('idle');
    a.onpause = () => setState('idle');
    a.onerror = () => setState('error');
    a.play().catch(() => setState('error'));
  };
  return <button className={`sample ${state}`} onClick={click} title="Play">{state === 'loading' ? '…' : state === 'playing' ? '■' : state === 'error' ? '!' : '▶'}</button>;
}
