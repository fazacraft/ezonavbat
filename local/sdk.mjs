// Local stand-in for the tgcloud `sdk`: real Bot API (fetch) + SQLite (node:sqlite).
// Lets the exact same tgcloud/ modules run on a laptop/server until the Serverless CLI is available.

import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// ---------- Bot API ----------
export class BotApiError extends Error {
  constructor(method, code, description, parameters) {
    super(`${method}: ${code} ${description}`);
    Object.assign(this, { method, code, description, parameters });
  }
}
export class InputFile { constructor(bytes, name, opts = {}) { Object.assign(this, { bytes, name, type: opts.type }); } }

const TOKEN = process.env.BOT_TOKEN;
// Methods that post something: retried only if the request surely never reached Telegram (no duplicates).
const SENDS = new Set(['sendMessage', 'sendDocument', 'sendPhoto', 'copyMessage', 'forwardMessage']);
const NOT_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
async function call(method, params = {}) {
  if (!TOKEN) throw new Error('BOT_TOKEN is not set');
  for (let attempt = 0; ; attempt++) {
    let data;
    try {
      const res = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
        signal: AbortSignal.timeout(method === 'getUpdates' ? 70000 : 30000),
      });
      data = await res.json();
    } catch (e) {
      // network blip (ECONNRESET, DNS, timeout) — retry a few times before giving up
      const code = e.cause?.code || e.code;
      if (attempt < 4 && (!SENDS.has(method) || NOT_SENT.has(code))) {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
        continue;
      }
      throw e;
    }
    if (data.ok) return data.result;
    if (data.error_code === 429 && attempt < 2) {
      await new Promise((r) => setTimeout(r, ((data.parameters?.retry_after ?? 1) + 1) * 1000));
      continue;
    }
    throw new BotApiError(method, data.error_code, data.description, data.parameters);
  }
}
export const api = new Proxy({}, { get: (_, method) => (params) => call(method, params) });

/** Download a file the user sent (document) → Buffer. */
export async function downloadFile(file_id) {
  const f = await call('getFile', { file_id });
  const res = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.file_path}`);
  if (!res.ok) throw new Error(`download failed: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------- schema DSL ----------
const DB_PATH = process.env.DB_PATH || new URL('./data/navbat.sqlite', import.meta.url).pathname;
mkdirSync(dirname(DB_PATH), { recursive: true });
const sqlite = new DatabaseSync(DB_PATH);
sqlite.exec('PRAGMA journal_mode = WAL');

export const sql = (strings, ...vals) => ({ __sql: String.raw({ raw: strings }, ...vals) });
function col(kind) {
  return (name, opts = {}) => {
    const c = { kind, name, mode: opts.mode, isPk: false, auto: false, hasDef: false, def: undefined, notNullFlag: false };
    c.primaryKey = (o = {}) => { c.isPk = true; c.auto = !!o.autoIncrement; return c; };
    c.notNull = () => { c.notNullFlag = true; return c; };
    c.unique = () => c;
    c.constraint = () => c;
    c.default = (v) => { c.hasDef = true; c.def = v; return c; };
    return c;
  };
}
export const text = col('text'), integer = col('integer'), boolean = col('boolean'), json = col('json');
export const index = (name) => ({ on: (...cols) => ({ __index: name, cols }) });

const q = (n) => `"${n}"`;
function toDb(c, v) {
  if (v === undefined || v === null) return null;
  if (c.kind === 'boolean') return v ? 1 : 0;
  if (c.kind === 'json') return JSON.stringify(v);
  if (c.mode === 'timestamp') return v instanceof Date ? Math.floor(v.getTime() / 1000) : v;
  return v;
}
function fromDb(c, v) {
  if (v === null || v === undefined) return null;
  if (c.kind === 'boolean') return !!v;
  if (c.kind === 'json') return JSON.parse(v);
  if (c.mode === 'timestamp') return new Date(Number(v) * 1000);
  return v;
}

export function table(name, cols, extra) {
  const t = { __name: name, __cols: cols };
  for (const [k, c] of Object.entries(cols)) { c.key = k; c.name = c.name || k; c.table = t; t[k] = c; }
  const defs = Object.values(cols).map((c) => {
    let d = `${q(c.name)} ${c.kind === 'text' || c.kind === 'json' ? 'TEXT' : 'INTEGER'}`;
    if (c.isPk) d += ' PRIMARY KEY' + (c.auto ? ' AUTOINCREMENT' : '');
    if (c.notNullFlag) d += ' NOT NULL';
    if (c.hasDef) d += ' DEFAULT ' + (c.def?.__sql ? c.def.__sql : typeof c.def === 'string' ? `'${c.def.replace(/'/g, "''")}'` : toDb(c, c.def));
    return d;
  });
  sqlite.exec(`CREATE TABLE IF NOT EXISTS ${q(name)} (${defs.join(', ')})`);
  if (extra) for (const ix of Object.values(extra(t))) {
    if (ix.__index) sqlite.exec(`CREATE INDEX IF NOT EXISTS ${q(ix.__index)} ON ${q(name)} (${ix.cols.map((c) => q(c.name)).join(', ')})`);
  }
  return t;
}

// ---------- query builder (the subset the bot uses) ----------
export const eq = (c, v) => ({ sql: `${q(c.name)} = ?`, params: [toDb(c, v)] });
export const and = (...ps) => ({ sql: ps.map((p) => `(${p.sql})`).join(' AND '), params: ps.flatMap((p) => p.params) });
export const desc = (c) => `${q(c.name)} DESC`;
export const asc = (c) => `${q(c.name)} ASC`;

const rowFrom = (t, r) => Object.fromEntries(Object.values(t.__cols).map((c) => [c.key, fromDb(c, r[c.name])]));
const thenable = (b, run) => { b.then = (ok, err) => Promise.resolve().then(run).then(ok, err); return b; };

export const db = {
  select() {
    return {
      from(t) {
        const s = { where: [], order: [], limit: null };
        const run = () => {
          let text = `SELECT * FROM ${q(t.__name)}`;
          const params = s.where.flatMap((w) => w.params);
          if (s.where.length) text += ' WHERE ' + s.where.map((w) => `(${w.sql})`).join(' AND ');
          if (s.order.length) text += ' ORDER BY ' + s.order.join(', ');
          if (s.limit != null) text += ` LIMIT ${Number(s.limit)}`;
          return sqlite.prepare(text).all(...params).map((r) => rowFrom(t, r));
        };
        const b = {
          where(...ps) { s.where.push(...ps); return b; },
          orderBy(...o) { s.order.push(...o); return b; },
          limit(n) { s.limit = n; return b; },
          all: async () => run(),
          get: async () => run()[0] ?? null,
        };
        return thenable(b, run);
      },
    };
  },
  insert(t) {
    return {
      values(obj) {
        let conflict = '';
        let conflictParams = [];
        const run = () => {
          const cols = Object.values(t.__cols).filter((c) => obj[c.key] !== undefined);
          const text = `INSERT INTO ${q(t.__name)} (${cols.map((c) => q(c.name)).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})${conflict}`;
          const r = sqlite.prepare(text).run(...cols.map((c) => toDb(c, obj[c.key])), ...conflictParams);
          return { rowsAffected: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid), rows: [] };
        };
        const b = {
          onConflictDoUpdate({ target, set }) {
            const cs = Object.entries(set).map(([k, v]) => [t.__cols[k], v]);
            conflict = ` ON CONFLICT(${q(target.name)}) DO UPDATE SET ${cs.map(([c]) => `${q(c.name)} = ?`).join(', ')}`;
            conflictParams = cs.map(([c, v]) => toDb(c, v));
            return b;
          },
          onConflictDoNothing() { conflict = ' ON CONFLICT DO NOTHING'; return b; },
          run: async () => run(),
        };
        return thenable(b, run);
      },
    };
  },
  update(t) {
    return {
      set(patch) {
        return {
          where(w) {
            const run = () => {
              const cs = Object.entries(patch).map(([k, v]) => [t.__cols[k], v]);
              const r = sqlite.prepare(`UPDATE ${q(t.__name)} SET ${cs.map(([c]) => `${q(c.name)} = ?`).join(', ')} WHERE ${w.sql}`)
                .run(...cs.map(([c, v]) => toDb(c, v)), ...w.params);
              return { rowsAffected: Number(r.changes) };
            };
            return thenable({ run: async () => run() }, run);
          },
        };
      },
    };
  },
  delete(t) {
    return {
      where(w) {
        const run = () => ({ rowsAffected: Number(sqlite.prepare(`DELETE FROM ${q(t.__name)} WHERE ${w.sql}`).run(...w.params).changes) });
        return thenable({ run: async () => run() }, run);
      },
    };
  },
};
