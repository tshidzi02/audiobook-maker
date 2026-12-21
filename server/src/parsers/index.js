// Turns an uploaded file (PDF, EPUB, DOCX, TXT, HTML) or a web article
// into { title, author, chapters: [{ title, text }] }.
import path from 'node:path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { parseHTML } from 'linkedom';
import { Readability } from '@mozilla/readability';

const CHAPTER_LINE = /^(chapter|chap\.|part|book|prologue|epilogue|interlude|introduction|preface|foreword|afterword)\b[\w\s.:'’,-]{0,70}$/i;
const ROMAN_LINE = /^(?=[MDCLXVI])M*(C[MD]|D?C{0,3})(X[CL]|L?X{0,3})(I[XV]|V?I{0,3})\.?$/;
const TARGET_PART = 15000; // characters per part when a file has no chapters

// ---------- text helpers ----------
export function cleanText(text) {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/­/g, '') // soft hyphens
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// PDFs give one line per printed line; glue lines back into paragraphs.
function unwrapPdfText(raw) {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => !/^--\s*\d+\s*of\s*\d+\s*--$/i.test(l)) // page markers
    .filter((l) => !/^(page\s*)?\d{1,4}$/i.test(l)); // bare page numbers
  const lengths = lines.filter((l) => l.length > 20).map((l) => l.length).sort((a, b) => a - b);
  const typical = lengths.length ? lengths[Math.floor(lengths.length * 0.8)] : 80;
  const out = [];
  let para = '';
  for (const line of lines) {
    if (!line) { if (para) out.push(para); para = ''; continue; }
    if (CHAPTER_LINE.test(line) || ROMAN_LINE.test(line) || /^(\*\s*){3,}$/.test(line)) {
      if (para) out.push(para);
      out.push(line);
      para = '';
      continue;
    }
    if (!para) { para = line; continue; }
    // A new line of dialogue after a finished sentence starts a new paragraph
    if (/[.!?"”’]$/.test(para) && /^["“]/.test(line)) { out.push(para); para = line; continue; }
    if (para.endsWith('-') && /^[a-z]/.test(line)) para = para.slice(0, -1) + line;
    else para += ' ' + line;
    const shortLine = line.length < typical * 0.7;
    if (shortLine && /[.!?"”’:]$/.test(line)) { out.push(para); para = ''; }
  }
  if (para) out.push(para);
  return out.join('\n\n');
}

// A title page before chapter 1 is not worth its own track.
function dropTinyOpening(chapters) {
  if (chapters.length > 1 && chapters[0].title === 'Opening' && chapters[0].text.length < 150) return chapters.slice(1);
  return chapters;
}

// Split one long text into chapters using headings like "Chapter 3".
export function splitIntoChapters(text, fallbackTitle = 'Part') {
  const paras = cleanText(text).split(/\n{2,}|\n(?=(?:chapter|part|prologue|epilogue)\b)/i).map((p) => p.trim()).filter(Boolean);
  const chapters = [];
  let current = null;
  for (const p of paras) {
    const isHeading = p.length < 80 && (CHAPTER_LINE.test(p) || ROMAN_LINE.test(p));
    if (isHeading) {
      if (current && current.text.trim()) chapters.push(current);
      else if (current) { current.title += ' ' + p; continue; }
      current = { title: p, text: '' };
    } else {
      if (!current) current = { title: 'Opening', text: '' };
      current.text += (current.text ? '\n\n' : '') + p;
    }
  }
  if (current && current.text.trim()) chapters.push(current);

  const headed = chapters.filter((c) => c.title !== 'Opening' && c.text.trim());
  if (headed.length >= 2) return dropTinyOpening(chapters.filter((c) => c.text.trim()));

  // No chapter headings: cut into similar-sized parts at paragraph breaks
  const parts = [];
  let buf = '';
  for (const p of paras) {
    if (buf && buf.length + p.length > TARGET_PART) { parts.push(buf); buf = ''; }
    buf += (buf ? '\n\n' : '') + p;
  }
  if (buf) parts.push(buf);
  if (parts.length === 1) return [{ title: fallbackTitle === 'Part' ? 'Full text' : fallbackTitle, text: parts[0] }];
  return parts.map((t, i) => ({ title: `${fallbackTitle} ${i + 1}`, text: t }));
}

function htmlToText(html) {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  document.querySelectorAll('script,style,nav,header,footer,aside,figure,sup.footnote').forEach((n) => n.remove());
  const blocks = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      const tag = child.tagName.toLowerCase();
      if (/^(p|h[1-6]|li|blockquote|pre|dd|dt)$/.test(tag)) {
        const t = child.textContent.replace(/\s+/g, ' ').trim();
        if (t) blocks.push(t);
      } else if (tag === 'hr') {
        blocks.push('* * *');
      } else if (tag === 'br') {
        // ignore
      } else {
        const hasBlockKids = child.querySelector('p,h1,h2,h3,h4,h5,h6,li,blockquote,div');
        if (hasBlockKids) walk(child);
        else {
          const t = child.textContent.replace(/\s+/g, ' ').trim();
          if (t) blocks.push(t);
        }
      }
    }
  };
  walk(document.body);
  return blocks.join('\n\n');
}

// ---------- formats ----------
async function parsePdf(buffer) {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    let info = {};
    try { info = (await parser.getInfo())?.info || {}; } catch { /* no metadata */ }
    const result = await parser.getText();
    const text = unwrapPdfText(result.text || '');
    if (text.replace(/\s/g, '').length < 50) {
      throw new Error('This PDF has no readable text (it may be scanned images). Try a text-based PDF, EPUB or DOCX.');
    }
    const clean = (v) => (v && !/^\(?anonymous\)?$|^untitled$/i.test(String(v).trim()) ? String(v).trim() : '');
    return { title: clean(info.Title), author: clean(info.Author), chapters: splitIntoChapters(text) };
  } finally {
    await parser.destroy?.();
  }
}

async function parseEpub(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const container = await zip.file('META-INF/container.xml')?.async('string');
  const opfPath = /full-path="([^"]+)"/.exec(container || '')?.[1];
  if (!opfPath) throw new Error('This EPUB looks damaged (no container.xml).');
  const opf = await zip.file(opfPath).async('string');
  const base = path.posix.dirname(opfPath);
  const { document } = parseHTML(opf.replace(/<\?xml[^>]*>/, ''));
  const pick = (sel) => document.querySelector(sel)?.textContent?.trim() || '';
  const title = pick('dc\\:title') || pick('title');
  const author = pick('dc\\:creator') || pick('creator');

  const manifest = {};
  document.querySelectorAll('item').forEach((it) => {
    manifest[it.getAttribute('id')] = { href: it.getAttribute('href'), type: it.getAttribute('media-type') };
  });
  const spine = [...document.querySelectorAll('itemref')].map((r) => manifest[r.getAttribute('idref')]).filter(Boolean);

  const chapters = [];
  for (const item of spine) {
    if (!/html|xml/.test(item.type || '')) continue;
    const filePath = path.posix.normalize(base === '.' ? item.href : `${base}/${decodeURIComponent(item.href)}`);
    const html = await (zip.file(filePath) || zip.file(item.href))?.async('string');
    if (!html) continue;
    const { document: doc } = parseHTML(html);
    const heading = doc.querySelector('h1,h2,h3')?.textContent?.replace(/\s+/g, ' ').trim();
    const bodyHtml = doc.querySelector('body')?.innerHTML || html;
    let text = cleanText(htmlToText(bodyHtml));
    if (!text) continue;
    if (heading && text.startsWith(heading)) text = text.slice(heading.length).trim();
    const lower = (heading || '').toLowerCase();
    if (/^(contents|table of contents|copyright|also by)/.test(lower) && text.length < 4000) continue;
    if (text.length < 300 && chapters.length && !heading) {
      chapters[chapters.length - 1].text += '\n\n' + text;
      continue;
    }
    chapters.push({ title: heading || `Section ${chapters.length + 1}`, text });
  }
  if (!chapters.length) throw new Error('No readable text found in this EPUB.');
  return { title, author, chapters };
}

async function parseDocx(buffer) {
  const { value: html } = await mammoth.convertToHtml({ buffer });
  const { document } = parseHTML(`<html><body>${html}</body></html>`);
  const headings = [...document.querySelectorAll('h1,h2')];
  if (headings.length >= 2) {
    const chapters = [];
    let current = { title: 'Opening', parts: [] };
    for (const node of document.body.children) {
      if (/^H[12]$/.test(node.tagName)) {
        if (current.parts.length) chapters.push(current);
        current = { title: node.textContent.trim(), parts: [] };
      } else {
        const t = node.textContent.replace(/\s+/g, ' ').trim();
        if (t) current.parts.push(t);
      }
    }
    if (current.parts.length) chapters.push(current);
    return { title: '', author: '', chapters: dropTinyOpening(chapters.map((c) => ({ title: c.title, text: c.parts.join('\n\n') }))) };
  }
  return { title: '', author: '', chapters: splitIntoChapters(htmlToText(html)) };
}

function parseHtmlDocument(html, url = 'https://example.com/') {
  const { document } = parseHTML(html);
  let title = document.querySelector('title')?.textContent?.trim() || '';
  let byline = '';
  let body = '';
  try {
    const article = new Readability(document, { charThreshold: 300 }).parse();
    if (article?.content) { body = article.content; title = article.title || title; byline = article.byline || ''; }
  } catch { /* fall back below */ }
  if (!body) body = parseHTML(html).document.body?.innerHTML || html;
  const text = cleanText(htmlToText(body));
  if (text.length < 100) throw new Error('Could not find the article text on that page.');
  void url;
  return { title, author: byline, chapters: splitIntoChapters(text) };
}

export async function parseUpload(buffer, filename) {
  const ext = path.extname(filename || '').toLowerCase();
  let book;
  if (ext === '.pdf') book = await parsePdf(buffer);
  else if (ext === '.epub') book = await parseEpub(buffer);
  else if (ext === '.docx') book = await parseDocx(buffer);
  else if (ext === '.html' || ext === '.htm') book = parseHtmlDocument(buffer.toString('utf8'));
  else if (ext === '.txt' || ext === '.md' || ext === '') book = { title: '', author: '', chapters: splitIntoChapters(buffer.toString('utf8')) };
  else throw new Error(`Sorry, ${ext} files are not supported yet. Use PDF, EPUB, DOCX, TXT or HTML.`);
  if (!book.title) book.title = path.basename(filename || 'Untitled', ext).replace(/[_-]+/g, ' ');
  return book;
}

export async function parseUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('That does not look like a web address.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https links work.');
  const res = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (audiobook-maker)' }, redirect: 'follow' });
  if (!res.ok) throw new Error(`The website answered with error ${res.status}.`);
  const type = res.headers.get('content-type') || '';
  const buffer = Buffer.from(await res.arrayBuffer());
  if (type.includes('pdf')) return parseUpload(buffer, 'article.pdf');
  if (type.includes('epub')) return parseUpload(buffer, 'book.epub');
  if (type.includes('text/plain')) return parseUpload(buffer, 'article.txt');
  return parseHtmlDocument(buffer.toString('utf8'), url);
}

export function parsePastedText(text, title) {
  if (!text || text.trim().length < 20) throw new Error('Please paste a bit more text.');
  return { title: title?.trim() || 'Pasted text', author: '', chapters: splitIntoChapters(text) };
}
