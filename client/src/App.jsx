import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, setPassword, formatDuration, formatMinutes, ApiError } from './api.js';
import Voiceover from './Voiceover.jsx';

const BUSY = ['scripting', 'recording'];
const VOICEOVER = '__voiceover'; // the video voiceover page

// Recruiter demo: a short original story with dialogue, so the full-cast mode has characters to voice.
const SAMPLE_STORY = `The Lantern Keeper

The storm reached the harbour just after dark. Nomsa climbed the last steps of the lighthouse, her lantern swinging in the wind.

"You're late," said old Mr Dlamini, without turning from the window. "The boats are still out there."

"The road flooded," Nomsa said, catching her breath. "I ran the last mile."

He finally looked at her, and the hard line of his mouth softened. "Then you've got your mother's stubbornness. Good. We'll need it tonight."

Far below, a small fishing boat rose and vanished between the waves. Nomsa pressed her hand to the cold glass.

"Is that Sipho's boat?" she whispered.

"It is," said Mr Dlamini. "And he's steering for the rocks. Light the second lamp. Quickly now!"

She struck the match with shaking fingers. The flame caught, flared, and the great beam swung out across the water. For a long moment nothing changed. Then, slowly, the little boat turned towards the light.

Mr Dlamini let out a breath he seemed to have held for an hour. "Well," he said quietly, "I suppose you'll be keeping this lantern after me."

Nomsa smiled for the first time that night. "Only if you teach me everything."`;

function DemoBanner({ onLoaded }) {
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try {
      const book = await api('/books', { method: 'POST', body: { text: SAMPLE_STORY, title: 'The Lantern Keeper (sample story)' } });
      await onLoaded(book.id);
    } catch (e) {
      alert(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="banner">
      <b>Recruiter demo.</b> You can upload a short book or article, or load a sample story with three characters and make a full-cast preview.
      Demo books are private to the demo and make a short preview only.{' '}
      <button onClick={load} disabled={busy}>{busy ? 'Loading…' : 'Load the sample story'}</button>
    </div>
  );
}

export default function App() {
  const [config, setConfig] = useState(null);
  const [books, setBooks] = useState([]);
  const [selected, setSelected] = useState(null); // book id or null for "new"
  const [needLogin, setNeedLogin] = useState(false);
  const [fatal, setFatal] = useState('');

  const loadBooks = useCallback(async () => {
    try {
      setBooks(await api('/books'));
      setNeedLogin(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) setNeedLogin(true);
      else setFatal(err.message);
    }
  }, []);

  useEffect(() => {
    api('/config').then(setConfig).catch(() => setFatal('Cannot reach the server. Is the SERVER window running?'));
    loadBooks();
  }, [loadBooks]);

  if (fatal && !config) return <div className="center-msg"><h2>Hmm.</h2><p>{fatal}</p><button onClick={() => window.location.reload()}>Try again</button></div>;
  if (!config) return <div className="center-msg"><div className="spinner" /></div>;
  if (needLogin) return <Login onDone={() => { loadBooks(); }} />;

  const noVoices = !config.providers.some((p) => p.enabled);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="/favicon.svg" alt="" />
          <div>
            <strong>My Audiobook</strong>
            <span>v{config.version}</span>
          </div>
        </div>
        <button className={`new-btn ${selected === null ? 'active' : ''}`} onClick={() => setSelected(null)}>+ New audiobook</button>
        {!config.demo && <button className={`new-btn ${selected === VOICEOVER ? 'active' : ''}`} onClick={() => setSelected(VOICEOVER)}>🎬 Video voiceover</button>}
        <div className="shelf-title">Your shelf</div>
        <div className="shelf">
          {books.length === 0 && <p className="muted small">Nothing here yet.</p>}
          {books.map((b) => (
            <button key={b.id} className={`shelf-item ${selected === b.id ? 'active' : ''}`} onClick={() => setSelected(b.id)}>
              <BookCover title={b.title} small />
              <div>
                <div className="shelf-name">{b.title}</div>
                <div className="shelf-status"><StatusDot phase={b.phase} /> {phaseLabel(b.phase)}</div>
              </div>
            </button>
          ))}
        </div>
      </aside>

      <main className="main">
        {config.demo && <DemoBanner onLoaded={async (id) => { await loadBooks(); setSelected(id); }} />}
        {noVoices && (
          <div className="banner warn">
            No voice service is set up yet. Open <code>server/.env</code>, paste a <b>GEMINI_API_KEY</b> or <b>ELEVENLABS_API_KEY</b>, then restart the server.
          </div>
        )}
        {selected === VOICEOVER ? <Voiceover config={config} /> : selected === null
          ? <NewBook onCreated={(b) => { setBooks((x) => [b, ...x]); setSelected(b.id); }} />
          : <BookPage key={selected} id={selected} config={config}
              onChange={(b) => setBooks((list) => list.map((x) => (x.id === b.id ? b : x)))}
              onDeleted={() => { setSelected(null); loadBooks(); }} />}
      </main>
    </div>
  );
}

function phaseLabel(phase) {
  return {
    new: 'Not started', scripting: 'Writing script…', casting: 'Choose voices', scripted: 'Script ready',
    recording: 'Recording…', done: 'Ready to listen', error: 'Needs attention',
  }[phase] || phase;
}

function StatusDot({ phase }) {
  return <span className={`dot dot-${phase}`} />;
}

function BookCover({ title, small }) {
  const hue = useMemo(() => [...(title || '?')].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7), [title]);
  return (
    <div className={`cover ${small ? 'small' : ''}`} style={{ background: `linear-gradient(150deg, hsl(${hue} 45% 32%), hsl(${(hue + 40) % 360} 50% 18%))` }}>
      <span>{(title || '?').slice(0, small ? 1 : 40)}</span>
    </div>
  );
}

function Login({ onDone }) {
  const [pw, setPw] = useState('');
  return (
    <div className="center-msg">
      <h2>🔒 Password</h2>
      <p>This audiobook studio is password protected.</p>
      <form onSubmit={(e) => { e.preventDefault(); setPassword(pw); onDone(); }}>
        <input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus placeholder="Password" />
        <button type="submit">Open</button>
      </form>
    </div>
  );
}

// ---------------- New book ----------------
function NewBook({ onCreated }) {
  const [tab, setTab] = useState('file');
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drag, setDrag] = useState(false);
  const inputRef = useRef();

  async function submit() {
    setError('');
    setBusy(true);
    try {
      let book;
      if (tab === 'file') {
        if (!file) throw new Error('Choose a file first.');
        const form = new FormData();
        form.append('file', file);
        if (title) form.append('title', title);
        book = await api('/books', { method: 'POST', form });
      } else if (tab === 'url') {
        book = await api('/books', { method: 'POST', body: { url, title } });
      } else {
        book = await api('/books', { method: 'POST', body: { text, title } });
      }
      onCreated(book);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <h1>Turn any text into an audiobook</h1>
      <p className="lead">Upload a book or article, pick who reads it, and choose a classic reading or a full-cast drama with a different voice for every character.</p>

      <div className="tabs">
        <button className={tab === 'file' ? 'on' : ''} onClick={() => setTab('file')}>📄 Upload a file</button>
        <button className={tab === 'url' ? 'on' : ''} onClick={() => setTab('url')}>🔗 Web article</button>
        <button className={tab === 'text' ? 'on' : ''} onClick={() => setTab('text')}>✍️ Paste text</button>
      </div>

      <div className="card">
        {tab === 'file' && (
          <div
            className={`drop ${drag ? 'drag' : ''}`}
            onClick={() => inputRef.current.click()}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0]); }}
          >
            <input ref={inputRef} type="file" hidden accept=".pdf,.epub,.docx,.txt,.md,.html,.htm" onChange={(e) => setFile(e.target.files[0] || null)} />
            <div className="drop-icon">📚</div>
            {file ? <p><b>{file.name}</b> ({(file.size / 1024 / 1024).toFixed(1)} MB)</p> : <p><b>Drop a file here</b> or click to choose</p>}
            <p className="muted small">PDF, EPUB, DOCX, TXT or HTML, up to 30 MB</p>
          </div>
        )}
        {tab === 'url' && (
          <label className="field">Link to the article
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
          </label>
        )}
        {tab === 'text' && (
          <label className="field">Your text
            <textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste a story, chapter or article. Lines like “Chapter 2” start a new chapter." />
          </label>
        )}
        <label className="field">Title (optional)
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="We'll use the file's own title if you leave this empty" />
        </label>
        {error && <div className="banner error">{error}</div>}
        <button className="primary big" disabled={busy} onClick={submit}>{busy ? 'Reading your file…' : 'Continue →'}</button>
      </div>
    </div>
  );
}

// ---------------- One book ----------------
function BookPage({ id, config, onChange, onDeleted }) {
  const [book, setBook] = useState(null);
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const b = await api(`/books/${id}`);
      setBook(b);
      onChange(b);
      setError('');
    } catch (err) {
      setError(err.message === 'Failed to fetch' || /\(50[0-9]\)/.test(err.message)
        ? 'Lost contact with the server. Check the SERVER window is open; this page reconnects by itself.'
        : err.message);
    }
  }, [id, onChange]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!book || !BUSY.includes(book.phase)) return undefined;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [book, refresh]);

  if (error && !book) return <div className="page"><div className="banner error">{error}</div></div>;
  if (!book) return <div className="center-msg"><div className="spinner" /></div>;

  const act = async (path, body) => {
    setError('');
    try {
      const b = await api(`/books/${id}/${path}`, { method: 'POST', body: body || {} });
      if (b?.id) { setBook(b); onChange(b); }
      setShowSettings(false);
      setTimeout(refresh, 500);
    } catch (err) { setError(err.message); }
  };

  const remove = async () => {
    if (!window.confirm(`Delete “${book.title}” and its audio?`)) return;
    await api(`/books/${id}`, { method: 'DELETE' });
    onDeleted();
  };

  const totalWords = book.chapters.reduce((n, c) => n + c.words, 0);
  const settingsOpen = book.phase === 'new' || showSettings;

  return (
    <div className="page">
      <header className="book-head">
        <BookCover title={book.title} />
        <div className="book-meta">
          <h1>{book.title}</h1>
          {book.author && <p className="muted">by {book.author}</p>}
          <p className="muted small">{book.chapters.length} chapters · {totalWords.toLocaleString()} words · {formatMinutes(totalWords)} of listening</p>
          <div className="row">
            {!settingsOpen && !BUSY.includes(book.phase) && <button onClick={() => setShowSettings(true)}>🎛️ Make it again with other settings</button>}
            <button className="ghost danger" onClick={remove}>Delete</button>
          </div>
        </div>
      </header>

      {error && <div className="banner error">{error}</div>}

      {book.phase === 'error' && (
        <div className="banner error">
          <b>Something stopped the work.</b> {book.error}
          <div className="row"><button className="primary" onClick={() => act('resume')}>↻ Resume</button></div>
        </div>
      )}

      {BUSY.includes(book.phase) && <Progress book={book} onStop={() => act('stop')} />}

      {book.phase === 'casting' && <CastEditor book={book} config={config} onRecord={() => act('record')} />}

      {settingsOpen && !BUSY.includes(book.phase) && (
        <Settings book={book} config={config} onStart={(s) => act('script', s)} onCancel={book.phase !== 'new' ? () => setShowSettings(false) : null} />
      )}

      {(book.outputs?.chapters?.length > 0) && <Player book={book} onCombine={!BUSY.includes(book.phase) ? () => act('combine') : null} />}

      {['done', 'casting'].includes(book.phase) && book.settings?.mode !== 'classic' && <ScriptViewer book={book} />}
    </div>
  );
}

function Progress({ book, onStop }) {
  const p = book.progress || { done: 0, total: 1 };
  const pct = Math.min(100, Math.round((p.done / Math.max(1, p.total)) * 100));
  return (
    <div className="card progress-card">
      <div className="eq"><span /><span /><span /><span /><span /></div>
      <div className="grow">
        <h3>{book.phase === 'scripting' ? 'Directing the performance' : 'In the recording booth'}</h3>
        <p className="muted">{p.label}</p>
        <div className="bar"><div style={{ width: `${pct}%` }} /></div>
        <p className="muted small">{pct}% · Keep this page open until it finishes. If it stops, press Resume and it carries on where it left off.</p>
      </div>
      <button className="ghost" onClick={onStop}>Stop</button>
    </div>
  );
}

// ---------------- Settings ----------------
function Settings({ book, config, onStart, onCancel }) {
  const prev = book.settings || {};
  const enabled = config.providers.filter((p) => p.enabled);
  const [provider, setProvider] = useState(prev.provider || config.defaultProvider || enabled[0]?.id || '');
  const [mode, setMode] = useState(prev.mode || 'performed');
  const [narrator, setNarrator] = useState(prev.narrator || config.personas[0].id);
  const [chapters, setChapters] = useState(new Set(prev.chapterIndexes || book.chapters.map((c) => c.index)));
  const [previewOnly, setPreviewOnly] = useState(prev.previewOnly ?? true);
  const [busy, setBusy] = useState(false);

  const words = book.chapters.filter((c) => chapters.has(c.index)).reduce((n, c) => n + c.words, 0);
  const toggle = (i) => setChapters((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  return (
    <div className="card settings">
      <h2>1. Choose the style</h2>
      <div className="modes">
        {config.modes.map((m) => (
          <button key={m.id} className={`mode ${mode === m.id ? 'on' : ''}`} onClick={() => setMode(m.id)}>
            <div className="mode-icon">{{ classic: '📖', performed: '🎭', fullcast: '🎬' }[m.id]}</div>
            <strong>{m.name}</strong>
            <span>{m.blurb}</span>
          </button>
        ))}
      </div>
      {mode !== 'classic' && !config.director && (
        <div className="banner info small">Tip: add an <b>OPENAI_API_KEY</b> or <b>ANTHROPIC_API_KEY</b> to <code>server/.env</code> so an AI director can plan the performance (who speaks, emotions, pauses). Without it a simpler built-in guesser is used.</div>
      )}

      <h2>2. Choose your narrator</h2>
      {enabled.length > 1 && (
        <div className="row">
          <span className="muted">Voice service:</span>
          {enabled.map((p) => (
            <button key={p.id} className={`chip ${provider === p.id ? 'on' : ''}`} onClick={() => setProvider(p.id)} title={p.note}>{p.label}</button>
          ))}
        </div>
      )}
      <div className="personas">
        {config.personas.map((p) => (
          <div key={p.id} className={`persona ${narrator === p.id ? 'on' : ''}`} onClick={() => setNarrator(p.id)}>
            <div className="avatar">{p.name[0]}</div>
            <div className="grow">
              <strong>{p.name}</strong>
              <span>{p.blurb}</span>
            </div>
            {provider && <SampleButton src={mediaUrl('/voices/preview', { provider, persona: p.id })} />}
          </div>
        ))}
      </div>

      <h2>3. Choose chapters</h2>
      <div className="row">
        <button className="chip" onClick={() => setChapters(new Set(book.chapters.map((c) => c.index)))}>All</button>
        <button className="chip" onClick={() => setChapters(new Set())}>None</button>
      </div>
      <div className="chapter-list">
        {book.chapters.map((c) => (
          <label key={c.index} className="chapter-row">
            <input type="checkbox" checked={chapters.has(c.index)} onChange={() => toggle(c.index)} />
            <span className="grow">{c.title}</span>
            <span className="muted small">{c.words.toLocaleString()} words</span>
          </label>
        ))}
      </div>

      <label className="switch">
        <input type="checkbox" checked={previewOnly} onChange={(e) => setPreviewOnly(e.target.checked)} />
        <span><b>Quick sample first</b> – only make about 2 minutes from the first chosen chapter, so you can hear it before paying for the whole book.</span>
      </label>

      <div className="start-row">
        <div className="muted">
          {previewOnly ? 'About 2 minutes of audio' : `${words.toLocaleString()} words · ${formatMinutes(words)} of audio`}
        </div>
        {onCancel && <button className="ghost" onClick={onCancel}>Cancel</button>}
        <button
          className="primary big"
          disabled={busy || !provider || chapters.size === 0}
          onClick={async () => { setBusy(true); await onStart({ provider, mode, narrator, chapterIndexes: [...chapters], previewOnly, autoRecord: mode !== 'fullcast' }); setBusy(false); }}
        >
          {mode === 'fullcast' ? 'Write the script & cast voices →' : 'Make my audiobook →'}
        </button>
      </div>
    </div>
  );
}

// A small ▶ button that plays a voice sample. Only one plays at a time.
let currentAudio = null;
function SampleButton({ src, label = '▶' }) {
  const [state, setState] = useState('idle');
  const audioRef = useRef(null);
  useEffect(() => () => { audioRef.current?.pause(); }, []);
  const play = (e) => {
    e.stopPropagation();
    if (state === 'playing' || state === 'loading') { audioRef.current?.pause(); setState('idle'); return; }
    currentAudio?.pause();
    const a = new Audio(src);
    audioRef.current = a;
    currentAudio = a;
    setState('loading');
    a.onplaying = () => setState('playing');
    a.onended = () => setState('idle');
    a.onpause = () => setState('idle');
    a.onerror = () => setState('error');
    a.play().catch(() => setState('error'));
  };
  return (
    <button className={`sample ${state}`} onClick={play} title="Hear a sample">
      {state === 'loading' ? '…' : state === 'playing' ? '■' : state === 'error' ? '!' : label}
    </button>
  );
}

// ---------------- Cast ----------------
function CastEditor({ book, config, onRecord }) {
  const [script, setScript] = useState(null);
  const [voices, setVoices] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    api(`/books/${book.id}/script`).then((s) => {
      setScript(s);
      return api(`/voices?provider=${s.provider}`);
    }).then((v) => setVoices(v.voices)).catch((err) => setError(err.message));
  }, [book.id]);

  if (error) return <div className="banner error">{error}</div>;
  if (!script) return <div className="card"><div className="spinner" /></div>;

  const save = async (patch) => {
    try { setScript(await api(`/books/${book.id}/cast`, { method: 'PUT', body: patch })); } catch (err) { setError(err.message); }
  };
  const voiceLabel = (v) => `${v.name} · ${v.gender}${v.tone ? ` · ${v.tone}` : ''}`;
  const persona = config.personas.find((p) => p.id === script.narrator);

  return (
    <div className="card">
      <h2>🎬 Meet your cast</h2>
      <p className="muted">{script.usedDirector && config.directorLabel ? `${config.directorLabel} ` : 'The director '}found {script.characters.length} speaking character{script.characters.length === 1 ? '' : 's'}{script.usedDirector ? '' : ' (with the simple built-in guesser)'}. Change any voice, press ▶ to hear it, then start recording.</p>
      <div className="cast">
        <div className="cast-row narrator">
          <div className="avatar">{persona?.name?.[0] || 'N'}</div>
          <div className="grow"><strong>Narrator</strong><span className="muted small">{persona?.name}</span></div>
          <select value={script.narratorVoice} onChange={(e) => save({ narratorVoice: e.target.value })}>
            {voices.map((v) => <option key={v.id} value={v.id}>{voiceLabel(v)}</option>)}
          </select>
          <SampleButton key={script.narratorVoice} src={mediaUrl('/voices/preview', { provider: script.provider, voice: script.narratorVoice })} />
        </div>
        {script.characters.map((c) => (
          <div key={c.name} className="cast-row">
            <div className="avatar alt">{c.name[0]}</div>
            <div className="grow">
              <strong>{c.name}</strong>
              <span className="muted small">{[c.gender !== 'unknown' && c.gender, c.age, `${c.lines} lines`].filter(Boolean).join(' · ')}</span>
              {c.description && <span className="small">{c.description}</span>}
            </div>
            <select value={script.cast[c.name] || ''} onChange={(e) => save({ cast: { [c.name]: e.target.value } })}>
              {voices.map((v) => <option key={v.id} value={v.id}>{voiceLabel(v)}</option>)}
            </select>
            <SampleButton key={script.cast[c.name]} src={mediaUrl('/voices/preview', { provider: script.provider, voice: script.cast[c.name], style: c.description ? `Performing the character ${c.name}: ${c.description}` : '' })} />
          </div>
        ))}
      </div>
      <div className="start-row">
        <span className="muted">{script.chapters.reduce((n, ch) => n + ch.segments.length, 0)} lines to record</span>
        <button className="primary big" onClick={onRecord}>🎙️ Start recording</button>
      </div>
    </div>
  );
}

// ---------------- Player ----------------
function Player({ book, onCombine }) {
  const chapters = book.outputs.chapters;
  const [current, setCurrent] = useState(chapters[0]?.file);
  const audioRef = useRef();
  const [rate, setRate] = useState(1);
  useEffect(() => { if (audioRef.current) audioRef.current.playbackRate = rate; }, [rate, current]);

  const idx = chapters.findIndex((c) => c.file === current);
  const next = () => { if (idx < chapters.length - 1) setCurrent(chapters[idx + 1].file); };

  return (
    <div className="card player">
      <h2>🎧 Listen</h2>
      <div className="now">
        <div className="grow">
          <div className="muted small">Now playing</div>
          <strong>{chapters[idx]?.title}</strong>
        </div>
        <select value={rate} onChange={(e) => setRate(Number(e.target.value))}>
          {[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
      </div>
      <audio ref={audioRef} key={current} controls autoPlay={idx > 0} src={mediaUrl(`/books/${book.id}/audio/${current}`, { v: chapters[idx]?.bytes || 0 })} onEnded={next} />
      <div className="tracks">
        {chapters.map((c) => (
          <div key={c.file} className={`track ${c.file === current ? 'on' : ''}`}>
            <button className="link grow" onClick={() => setCurrent(c.file)}>{c.title}</button>
            <span className="muted small">{formatDuration(c.durationMs)}</span>
            <a className="dl" href={mediaUrl(`/books/${book.id}/audio/${c.file}`, { download: 1, v: c.bytes || 0 })} title="Download this chapter">⬇</a>
          </div>
        ))}
      </div>
      <div className="row">
        {onCombine && (
          <button onClick={onCombine} title="Joins every chapter you have recorded for this book, including ones from earlier runs, into the whole-book files">
            🔗 Combine all saved chapters
          </button>
        )}
        {book.outputs.full && (
          <a className="button primary" href={mediaUrl(`/books/${book.id}/audio/${book.outputs.full.file}`, { download: 1, v: book.outputs.full.bytes })}>
            ⬇ Whole book as MP3 ({formatDuration(book.outputs.full.durationMs)}, {(book.outputs.full.bytes / 1024 / 1024).toFixed(1)} MB)
          </a>
        )}
        {book.outputs.m4b && (
          <a className="button primary" href={mediaUrl(`/books/${book.id}/audio/${book.outputs.m4b.file}`, { download: 1, v: book.outputs.m4b.bytes })} title="One audiobook file with chapters, for audiobook apps">
            ⬇ Whole book as M4B ({(book.outputs.m4b.bytes / 1024 / 1024).toFixed(1)} MB)
          </a>
        )}
      </div>
      {book.settings?.previewOnly && book.phase === 'done' && <p className="banner info small">This was a quick sample. Like it? Press “Make it again with other settings” at the top and switch off “Quick sample first”.</p>}
    </div>
  );
}

// ---------------- Script ----------------
function ScriptViewer({ book }) {
  const [open, setOpen] = useState(false);
  const [script, setScript] = useState(null);
  useEffect(() => { if (open && !script) api(`/books/${book.id}/script`).then(setScript).catch(() => {}); }, [open, script, book.id]);
  const colour = (name) => `hsl(${[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 3)} 60% 70%)`;
  return (
    <div className="card">
      <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Show the performance script</button>
      {open && script && script.chapters.map((ch) => (
        <div key={ch.index} className="script-chapter">
          <h3>{ch.title}</h3>
          {ch.segments.map((s, i) => (
            <p key={i} className={`line ${s.speaker === 'Narrator' ? 'narr' : ''}`}>
              {s.speaker !== 'Narrator' && <b style={{ color: colour(s.speaker) }}>{s.speaker}: </b>}
              {s.text}
              {s.style && <em> ({s.style})</em>}
            </p>
          ))}
        </div>
      ))}
    </div>
  );
}
