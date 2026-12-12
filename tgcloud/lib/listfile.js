// A new duty list from E'zoza: an .xlsx file or pasted text → names → diff against the current list.
// No npm: the xlsx zip is read with node:zlib, the sheet XML with regexes.

import { inflateRawSync } from 'node:zlib';
import { normalizeName } from './schedule.js';

// ---------- xlsx ----------

/** Minimal zip reader: { name → Buffer } (stored and deflated entries). */
function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('bad zip');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    if (method === 0) out[name] = data;
    else if (method === 8) out[name] = inflateRawSync(data);
    p += 46 + nlen + elen + clen;
  }
  return out;
}

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const textOf = (xml) => unxml([...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));

/** First worksheet → [{ col: 'D', row: 9, value }] */
export function xlsxCells(buf) {
  const z = unzip(buf);
  const shared = z['xl/sharedStrings.xml']
    ? [...z['xl/sharedStrings.xml'].toString('utf8').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]))
    : [];
  const sheetName = Object.keys(z).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)) - parseInt(b.match(/\d+/)))[0];
  if (!sheetName) throw new Error('no worksheet');
  const xml = z[sheetName].toString('utf8');
  const cells = [];
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = m[1].match(/\br="([A-Z]+)(\d+)"/);
    if (!ref || !m[2]) continue;
    const type = (m[1].match(/\bt="(\w+)"/) || [])[1];
    const v = (m[2].match(/<v>([^<]*)<\/v>/) || [])[1];
    let value = type === 's' ? shared[Number(v)] : type === 'inlineStr' ? textOf(m[2]) : v != null ? unxml(v) : null;
    if (value == null) continue;
    cells.push({ col: ref[1], row: Number(ref[2]), value: String(value) });
  }
  return cells;
}

// ---------- names ----------

const clean = (s) => String(s).replace(/ /g, ' ').replace(/\s+/g, ' ').trim();

/** Does the cell look like a person's full name? (2–6 words, letters only, not a header) */
export function looksLikeName(s) {
  const t = clean(s).replace(/^\d+\s*[.)]\s*/, '');
  if (t.length < 5 || t.length > 80 || /\d/.test(t)) return false;
  const words = t.split(' ');
  if (words.length < 2 || words.length > 6) return false;
  // header cells ("F.I.Sh.", "Familiya ism", "Navbatchilik jadvali"...) — whole words only ("Ismoilov" is a name)
  if (/(^|\s)(f\.?\s*i\.?\s*sh\.?|familiyasi?|ismi?|sana|kuni?|navbat\S*|vazifa\S*|jadval\S*)(?=\s|$)/i.test(t)) return false;
  return /^[\p{L}\s'‘’ʻʼ`´.-]+$/u.test(t);
}

/** Names from an xlsx: the column that matches the current list best (else the one with most name-like cells). */
export function namesFromXlsx(buf, currentNames = []) {
  const cells = xlsxCells(buf);
  const known = new Set(currentNames.map(normalizeName));
  const byCol = new Map();
  for (const c of cells) {
    if (!looksLikeName(c.value)) continue;
    if (!byCol.has(c.col)) byCol.set(c.col, []);
    byCol.get(c.col).push(c);
  }
  let best = null;
  let bestScore = -1;
  for (const [col, list] of byCol) {
    const score = list.filter((c) => known.has(normalizeName(c.value))).length * 1000 + list.length;
    if (score > bestScore) { best = col; bestScore = score; }
  }
  if (!best) return [];
  return byCol.get(best).sort((a, b) => a.row - b.row).map((c) => clean(c.value).replace(/^\d+\s*[.)]\s*/, ''));
}

/** Names from pasted text: one per line, numbering ("1.", "1)") removed. */
export function namesFromText(text) {
  return String(text).split(/\r?\n/).map((l) => clean(l).replace(/^\d+\s*[.)-]?\s*/, '')).filter(looksLikeName);
}

// ---------- diff ----------

const key2 = (s) => normalizeName(s).split(' ').slice(0, 2).join(' ');

/**
 * Compare a new list with the people active now.
 * → { order: [pid | {new: name}], added: [name], removed: [pid], renamed: [[pid, newName]], dupes: [name] }
 */
export function diffList(state, names, activePids) {
  const seen = new Set();
  const dupes = [];
  const uniq = [];
  for (const n of names) {
    const k = normalizeName(n);
    if (seen.has(k)) { dupes.push(n); continue; }
    seen.add(k);
    uniq.push(n);
  }
  const free = new Set(activePids);
  const byFull = new Map(activePids.map((p) => [normalizeName(state.people[p]), p]));
  const order = [];
  const renamed = [];
  const added = [];
  const pending = [];
  // exact matches first, so a rename can't steal someone else's exact match
  for (const n of uniq) {
    const p = byFull.get(normalizeName(n));
    if (p != null && free.has(p)) { free.delete(p); order.push(p); } else { order.push(null); pending.push([order.length - 1, n]); }
  }
  for (const [i, n] of pending) {
    // same surname + first name, different spelling of the rest → the same person, renamed
    const cands = [...free].filter((p) => key2(state.people[p]) === key2(n));
    if (cands.length === 1) {
      free.delete(cands[0]);
      order[i] = cands[0];
      renamed.push([cands[0], n]);
    } else {
      order[i] = { new: n };
      added.push(n);
    }
  }
  const removed = activePids.filter((p) => free.has(p));
  return { order, added, removed, renamed, dupes };
}
