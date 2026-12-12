// The thinking part of the chat: when something happens that the schedule rules don't settle
// (someone stood on another day, a swap that nobody announced, a new person, ...), the model looks at
// the facts, E'zoza's own rules and the conversation so far, and either asks her a short question with
// options or proposes a list of actions. The engine (schedule.js) does every date calculation and shows
// the exact result; nothing changes until she presses ✅. Her general answers become rules for next time.
//
// Pure module (no `sdk`): facts in, prompt out, model output validated, actions simulated.

import * as S from './schedule.js';

export const OPS = ['put', 'empty', 'swap', 'shift', 'absent', 'remove', 'add'];
export const MODES = ['ask', 'plan', 'answer'];

/** E'zoza's rule from the group (10.12) — the first one the bot knows. */
export const SEED_RULES = [
  { id: 1, text: "Navbatchilik kunlari surilmaydi: hamma ro'yxatdagi o'z kunida turadi. Faqat o'rin almashganlar mustasno.", at: '2026-12-10', by: "E'zoza (guruhda)" },
];

const WD = ['Yakshanba', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba'];
const wd = (iso) => WD[new Date(iso + 'T00:00:00Z').getUTCDay()];
export const shortName = (state, pid) => (pid == null ? "hech kim" : state.people[pid].split(' ').slice(0, 2).join(' '));

/** People named in these texts (one clear match per word). */
export function mentioned(state, texts, today) {
  const out = new Set();
  for (const t of texts) {
    const words = String(t || '').split(/[\s,.!?;:()«»"]+/)
      .map((w) => w.replace(/(lar|ning|niki|ni|ga|dan|da|ham|aka|opa)$/i, ''))
      .filter((w) => w.length >= 4 && /^[A-ZА-ЯЎҚҒҲa-zа-яўқғҳʻʼ'‘’`-]+$/.test(w));
    for (const w of words) {
      const hits = S.findPerson(state, w, today);
      if (hits.length === 1) out.add(hits[0]);
    }
  }
  return [...out];
}

/** Short date as the model reads and writes it ("05.12"). */
export const dm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/** "05.12" / "2026-12-05" from the model → ISO, the nearest such date to today. */
export function fromDM(s, today) {
  if (typeof s !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})\.(\d{1,2})$/.exec(s.trim());
  return m ? S.parseDate(`${m[1]}.${m[2]}`, today) : null;
}

/**
 * What the model sees (the same text in training — qwen3-duty-ai/scripts/gen_agent.mjs — and in the bot):
 * today, E'zoza's rules, the schedule around today (past days: who really stood; later: the plan),
 * who still owes a day, and the days of the people named in the conversation.
 * `days` = { [iso]: { status } } for past days (approved / none / pending).
 */
export function system(state, today, { days = {}, people = [], rules = [], back = 6, ahead = 9 } = {}) {
  const lines = [];
  for (let k = -back; k <= ahead; k++) {
    const d = S.addDays(today, k);
    const p = S.dutyOn(state, d);
    const own = S.ownerOn(state, d);
    let tag = '';
    if (d < today) {
      const st = days[d]?.status;
      tag = p == null ? '' : st === 'approved' ? " [e'lon qilingan]" : " [e'lon qilinmagan]";
    } else if (d === today) tag = ' [bugun]';
    const ownNote = own != null && own !== p ? ` (${shortName(state, own)}ning kuni)` : '';
    lines.push(`${dm(d)} ${wd(d)}: ${shortName(state, p)}${ownNote}${tag}`);
  }
  const who = people.map((pid) => {
    if (!S.isActive(state, pid, today)) return `${shortName(state, pid)} — ro'yxatda yo'q`;
    const mine = [];
    for (let k = -14; k <= 75 && mine.length < 3; k++) {
      const d = S.addDays(today, k);
      if (S.dutyOn(state, d) === pid) mine.push(dm(d));
    }
    return `${shortName(state, pid)} — ${mine.join(', ') || "navbati yo'q"}`;
  });
  const owe = S.waiting(state, today).map((p) => shortName(state, p));
  return [
    `Navbatchilik yordamchisi. Bugun ${dm(today)}.${today.slice(0, 4)} ${wd(today)}.`,
    `Qoidalar:\n${rules.length ? rules.map((r, i) => `${i + 1}. ${r.text}`).join('\n') : "yo'q"}`,
    `Jadval:\n${lines.join('\n')}`,
    owe.length ? `Navbati qolgan: ${owe.join(', ')}` : '',
    who.length ? `Tilga olinganlar: ${who.join('; ')}` : '',
  ].filter(Boolean).join('\n');
}

/** The model's answer as the training data writes it (empty fields left out). */
export function render(o) {
  const out = {};
  if (o.asos) out.asos = o.asos; // the model names its ground first ("2-qoida" / "qoida yo'q"), then decides
  out.mode = o.mode;
  if (o.text) out.text = o.text;
  if (o.options?.length) out.options = o.options;
  if (o.actions?.length) {
    out.actions = o.actions.map((a) => {
      const x = { op: a.op };
      for (const k of ['date', 'date2', 'person']) if (a[k] != null) x[k] = a[k];
      return x;
    });
  }
  if (o.rule) out.rule = o.rule;
  return JSON.stringify(out);
}

/** Model output → clean object (bad fields dropped). Throws only on a hopeless answer. */
export function validate(o, today) {
  if (!o || typeof o !== 'object' || !MODES.includes(o.mode)) throw new Error(`bad agent output: ${JSON.stringify(o).slice(0, 120)}`);
  const text = typeof o.text === 'string' ? o.text.trim().slice(0, 600) : '';
  const options = Array.isArray(o.options) ? o.options.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 120)).slice(0, 4) : [];
  const actions = Array.isArray(o.actions) ? o.actions.filter((a) => a && OPS.includes(a.op)).map((a) => ({
    op: a.op,
    date: fromDM(a.date, today),
    date2: fromDM(a.date2, today),
    person: typeof a.person === 'string' && a.person.trim() ? a.person.trim() : null,
  })).slice(0, 6) : [];
  const rule = typeof o.rule === 'string' && o.rule.trim().length > 8 ? o.rule.trim().slice(0, 300) : null;
  const asos = typeof o.asos === 'string' ? o.asos.trim().slice(0, 40) : null;
  let mode = o.mode;
  if (mode === 'ask' && options.length < 2) mode = actions.length ? 'plan' : 'answer';
  if (mode === 'plan' && !actions.length) mode = 'answer';
  return { asos, mode, text, options: mode === 'ask' ? options : [], actions: mode === 'plan' ? actions : [], rule };
}

/** Person name from the model → pid, or an error text. */
function person(state, name, date) {
  if (!name) return { error: 'ism yozilmagan' };
  const hits = S.findPerson(state, name, date);
  if (hits.length === 1) return { pid: hits[0] };
  // "Qadamov Qadamboy (o'z kuni: ...)" style garbage → try the first two words
  const two = name.split(/\s+/).slice(0, 2).join(' ');
  const again = two !== name ? S.findPerson(state, two, date) : [];
  if (again.length === 1) return { pid: again[0] };
  return { error: hits.length ? `«${name}» — bir nechta odam` : `«${name}» ro'yxatda yo'q` };
}

/**
 * Check the actions against the facts and turn names into pids (nothing is changed).
 * Returns { steps, errors }. A step = action + pid.
 */
export function resolveActions(state, today, actions) {
  const steps = [];
  const errors = [];
  const minDate = S.addDays(today, -30);
  const maxDate = S.addDays(today, 180);
  const okDate = (d, past = true) => d && d >= (past ? minDate : today) && d <= maxDate;
  for (const a of actions) {
    const s = { ...a };
    const needPerson = ['put', 'absent', 'remove'].includes(a.op);
    if (needPerson) {
      const r = person(state, a.person, a.date || today);
      if (r.error) { errors.push(r.error); continue; }
      s.pid = r.pid;
    }
    if (a.op === 'put' || a.op === 'empty' || a.op === 'shift') {
      if (!okDate(a.date)) { errors.push(`${a.op}: sana noto'g'ri (${a.date})`); continue; }
    } else if (a.op === 'swap') {
      if (!okDate(a.date) || !okDate(a.date2) || a.date === a.date2) { errors.push(`swap: sanalar noto'g'ri (${a.date}, ${a.date2})`); continue; }
    } else if (a.op === 'absent') {
      if (!okDate(a.date, false) || !okDate(a.date2, false) || a.date2 < a.date) { errors.push(`absent: sanalar noto'g'ri (${a.date}–${a.date2})`); continue; }
    } else if (a.op === 'remove') {
      s.date = a.date && okDate(a.date) ? a.date : today;
    } else if (a.op === 'add') {
      if (!a.person || a.person.split(/\s+/).length < 2) { errors.push("add: to'liq ism kerak"); continue; }
    }
    steps.push(s);
  }
  return { steps, errors };
}

/** Apply resolved steps to `state` (mutates). Returns notes for the preview. */
export function applySteps(state, today, steps) {
  const notes = [];
  for (const s of steps) {
    switch (s.op) {
      case 'put': S.putOn(state, s.date, s.pid); break;
      case 'empty': S.putOn(state, s.date, null); break;
      case 'swap': S.swapDates(state, s.date, s.date2); break;
      case 'shift': S.shiftFrom(state, s.date); break;
      case 'absent': {
        const moved = S.absenceSwap(state, s.pid, s.date, s.date2);
        state.absences.push({ pid: s.pid, from: s.date, to: s.date2, reason: 'b' });
        notes.push({ absent: s.pid, from: s.date, to: s.date2, moved });
        break;
      }
      case 'remove': S.removePerson(state, s.pid, s.date); notes.push({ removed: s.pid, date: s.date }); break;
      case 'add': { const pid = S.addPerson(state, s.person, today); notes.push({ added: pid }); break; }
      default: break;
    }
  }
  return notes;
}

/** Days whose person differs between two states: [{ date, before, after }]. */
export function diff(before, after, today, { back = 30, ahead = 120 } = {}) {
  const out = [];
  for (let k = -back; k <= ahead; k++) {
    const d = S.addDays(today, k);
    const a = S.dutyOn(before, d);
    const b = S.dutyOn(after, d);
    if (a !== b) out.push({ date: d, before: a, after: b });
  }
  return out;
}

/** The conversation so far ([{ role, content }], assistant turns = rendered JSON) + her new message. */
export function messages(system, turns, text) {
  return [{ role: 'system', content: system }, ...turns.slice(-6), { role: 'user', content: text }];
}
