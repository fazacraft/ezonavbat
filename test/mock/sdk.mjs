// In-memory stand-in for the tgcloud `sdk` (db + api), just enough for flow tests.

export class BotApiError extends Error {
  constructor(method, code, description) { super(description); this.method = method; this.code = code; this.description = description; }
}
export class InputFile {}

// ---------- db ----------
const store = new Map(); // table name -> rows[]
export function resetDb() { store.clear(); }
const rowsOf = (t) => { if (!store.has(t.__name)) store.set(t.__name, []); return store.get(t.__name); };

function col(kind) {
  return (name, opts = {}) => {
    const c = { kind, name, opts, isPk: false, def: undefined, hasDef: false };
    c.primaryKey = (o = {}) => { c.isPk = true; c.auto = !!o.autoIncrement; return c; };
    c.notNull = () => c; c.unique = () => c; c.constraint = () => c;
    c.default = (v) => { c.hasDef = true; c.def = v; return c; };
    return c;
  };
}
export const text = col('text'), integer = col('integer'), boolean = col('boolean'), json = col('json');
export const sql = (strings) => ({ __sql: strings.join('') });
export const index = () => ({ on: () => ({}) });
export function table(name, cols) {
  const t = { __name: name, __cols: cols };
  for (const [k, c] of Object.entries(cols)) { c.key = k; c.table = t; t[k] = c; }
  return t;
}
const clone = (v) => (v === undefined ? v : structuredClone(v));
function withDefaults(t, obj) {
  const row = {};
  for (const [k, c] of Object.entries(t.__cols)) {
    if (obj[k] !== undefined) row[k] = clone(obj[k]);
    else if (c.hasDef) row[k] = c.def && c.def.__sql ? new Date() : clone(c.def);
    else row[k] = null;
  }
  return row;
}
const pkOf = (t) => Object.values(t.__cols).find((c) => c.isPk);
export const eq = (c, v) => (r) => r[c.key] === v;
export const desc = (c) => ({ c, dir: -1 });
export const asc = (c) => ({ c, dir: 1 });

function thenable(obj, run) { obj.then = (res, rej) => Promise.resolve().then(run).then(res, rej); return obj; }

export const db = {
  select() {
    return {
      from(t) {
        const q = { preds: [], ord: null, lim: Infinity };
        const exec = () => {
          let rows = rowsOf(t).filter((r) => q.preds.every((p) => p(r)));
          if (q.ord) rows = [...rows].sort((a, b) => (a[q.ord.c.key] > b[q.ord.c.key] ? 1 : -1) * q.ord.dir);
          return rows.slice(0, q.lim).map(clone);
        };
        const b = {
          where(p) { q.preds.push(p); return b; },
          orderBy(o) { q.ord = o; return b; },
          limit(n) { q.lim = n; return b; },
          all: async () => exec(),
          get: async () => exec()[0] ?? null,
        };
        return thenable(b, exec);
      },
    };
  },
  insert(t) {
    return {
      values(obj) {
        let conflict = null;
        const exec = () => {
          const rows = rowsOf(t); const pk = pkOf(t);
          const row = withDefaults(t, obj);
          if (pk && pk.auto && row[pk.key] == null) row[pk.key] = rows.length + 1;
          const ex = pk ? rows.find((r) => r[pk.key] === row[pk.key]) : null;
          if (ex) {
            if (!conflict) throw new Error(`UNIQUE constraint failed: ${t.__name}`);
            if (conflict.set) Object.assign(ex, clone(conflict.set));
            return { rowsAffected: conflict.set ? 1 : 0 };
          }
          rows.push(row);
          return { rowsAffected: 1 };
        };
        const b = {
          onConflictDoUpdate(o) { conflict = o; return b; },
          onConflictDoNothing(o) { conflict = o || {}; return b; },
          run: async () => exec(),
        };
        return thenable(b, exec);
      },
    };
  },
  update(t) {
    return { set(patch) { return { where(p) { const exec = () => { for (const r of rowsOf(t)) if (p(r)) Object.assign(r, clone(patch)); return {}; }; return thenable({ run: async () => exec() }, exec); } }; } };
  },
  delete(t) {
    return { where(p) { const exec = () => { store.set(t.__name, rowsOf(t).filter((r) => !p(r))); return {}; }; return thenable({ run: async () => exec() }, exec); } };
  },
};

// ---------- api ----------
export const calls = [];
export const config = { admins: new Set(), blockedDM: new Set(), username: 'navbat_test_bot', files: new Map() };
export async function downloadFile(file_id) {
  if (!config.files.has(file_id)) throw new Error('no such file');
  return config.files.get(file_id);
}
let nextId = 100;
export function resetApi() { calls.length = 0; nextId = 100; config.admins.clear(); config.blockedDM.clear(); config.files.clear(); }
export const api = new Proxy({}, {
  get: (_, method) => async (params = {}) => {
    calls.push({ method, params });
    if (method === 'getMe') return { id: 1, is_bot: true, username: config.username };
    if (method === 'getChatMember') return { status: config.admins.has(params.user_id) ? 'administrator' : 'member' };
    if (method === 'sendMessage') {
      if (config.blockedDM.has(params.chat_id)) throw new BotApiError(method, 403, 'Forbidden: bot was blocked by the user');
      return { message_id: nextId++, chat: { id: params.chat_id, type: params.chat_id > 0 ? 'private' : 'supergroup' }, text: params.text };
    }
    return true;
  },
});
