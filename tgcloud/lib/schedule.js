// Pure scheduling logic — no `sdk` imports, so Node tests can import it too.
//
// Rotation in rounds ("aylana"): every day the duty goes to the first person in list order
// who hasn't done duty yet in the current round. A new round starts only when everyone
// active has done theirs. So:
//   - someone who already did duty (a swap, a replacement) is skipped until the next round;
//   - someone who couldn't make it (sick) is moved to the end of the round, never lost;
//   - someone absent (vacation, trip) isn't picked on those days and comes first after;
//   - someone who left is removed from the list.
//
// State
//   people[pid]          every name ever known (append-only; pid = index)
//   order[]              pids in list order (new people appended)
//   removed{pid: date}   not in the list from `date` on
//   added{pid: date}     in the list from `date` on
//   overrides{date}      pid | null — who actually was / will be on duty that day (null = nobody).
//                        Past days are frozen here, so later changes never rewrite history.
//   defers{date: [pid]}  "couldn't make it" on `date` → moved to the end of the current round
//   absences[]           { pid, from, to, reason }
// Dates are ISO strings (YYYY-MM-DD) in Asia/Tashkent (UTC+5, no DST).

import { START, ROSTER } from './roster.js';
import { HISTORY, LEFT } from './history.js';

const DAY_MS = 86400000;
const TZ_OFFSET_MS = 5 * 3600000;
const WEEKDAYS = ['Yakshanba', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba'];
const HORIZON_DAYS = 400;

// ---------- dates ----------

export function todayISO(now = Date.now()) {
  return new Date(now + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  return new Date(Date.parse(iso + 'T00:00:00Z') + n * DAY_MS).toISOString().slice(0, 10);
}

/** b - a in days */
export function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY_MS);
}

export function weekday(iso) {
  return WEEKDAYS[new Date(iso + 'T00:00:00Z').getUTCDay()];
}

export function fmtDate(iso) {
  const [, m, d] = iso.split('-');
  return `${d}.${m}`;
}

export function fmtDay(iso) {
  return `${fmtDate(iso)} (${weekday(iso)})`;
}

function validISO(y, m, d) {
  const iso = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = Date.parse(iso + 'T00:00:00Z');
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== iso) return null;
  return iso;
}

/** "bugun" | "ertaga" | "kecha" | "5.12" | "05.12.2026" | "2026-12-05" → ISO or null */
export function parseDate(input, today) {
  const s = String(input || '').trim().toLowerCase();
  if (s === 'bugun') return today;
  if (s === 'ertaga') return addDays(today, 1);
  if (s === 'indinga') return addDays(today, 2);
  if (s === 'kecha') return addDays(today, -1);
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return validISO(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?$/.exec(s);
  if (!m) return null;
  const d = +m[1];
  const mo = +m[2];
  if (m[3]) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return validISO(y, mo, d);
  }
  const ty = +today.slice(0, 4);
  let best = null;
  for (const y of [ty - 1, ty, ty + 1]) {
    const iso = validISO(y, mo, d);
    if (iso && (best === null || Math.abs(diffDays(today, iso)) < Math.abs(diffDays(today, best)))) best = iso;
  }
  return best;
}

/** "10.12-24.12" | "10.12 - 24.12" | "bugun-20.12" → { from, to } or null */
export function parseRange(input, today) {
  const m = /^\s*(\S+?)\s*(?:-|–|—|\.\.)\s*(\S+)\s*$/.exec(String(input || ''));
  if (m) {
    const from = parseDate(m[1], today);
    const to = parseDate(m[2], today);
    if (from && to && from <= to) return { from, to };
    if (from && to) return null;
  }
  const one = parseDate(input, today);
  return one ? { from: one, to: one } : null;
}

// ---------- state ----------

export function initialState() {
  const overrides = {};
  for (const [date, name] of HISTORY) overrides[date] = name == null ? null : ROSTER.indexOf(name);
  const removed = Object.fromEntries(LEFT.map(([name, date]) => [ROSTER.indexOf(name), date]));
  return {
    v: 2,
    people: [...ROSTER],
    order: ROSTER.map((_, i) => i),
    removed,
    added: {},
    overrides,
    defers: {},
    absences: [],
    groupId: null,
    ticksUntil: null,
    refillWarnedOn: null,
    templates: {},
  };
}

/** Bring an older saved state to the current shape (keeps settings, rebuilds the rotation). */
export function migrateState(saved) {
  if (saved && saved.v === 2) return saved;
  const fresh = initialState();
  if (saved) {
    for (const k of ['groupId', 'ticksUntil', 'refillWarnedOn', 'templates']) if (saved[k] != null) fresh[k] = saved[k];
  }
  return fresh;
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export function isActive(state, pid, date) {
  if (has(state.removed, pid) && state.removed[pid] <= date) return false;
  if (has(state.added, pid) && state.added[pid] > date) return false;
  return true;
}

export function activeRoster(state, date) {
  return state.order.filter((pid) => isActive(state, pid, date));
}

export function absenceOf(state, pid, date) {
  return state.absences.find((a) => a.pid === pid && a.from <= date && date <= a.to) || null;
}

// ---------- the simulation ----------

const cache = new WeakMap();
function signature(state) {
  return JSON.stringify([state.order, state.removed, state.added, state.overrides, state.defers, state.absences, state.slots]);
}

/**
 * Calendar rotation (E'zoza's rule: "hamma o'zini kunida, faqat o'rin almashganlar mustasno").
 * Each round gives every person active at its start a FIXED day, in list order. Nobody moves when
 * something happens to someone else:
 *  - a day whose owner can't stand (left, away, replaced by an override, day left empty) is a gap;
 *    the owner, unless booked on another day of the round (a swap), owes the duty;
 *  - a gap with no override is filled by the first person who owes (else nobody — E'zoza picks);
 *  - after the last fixed day, people who still owe and newcomers get extra days; then a new round.
 * Returns { duty: Map(date → pid|null), rounds: Map(date → { done:Set, deferred:Set }) at the start of each day }.
 */
function simulate(state, until) {
  const sig = signature(state);
  const hit = cache.get(state);
  if (hit && hit.sig === sig && hit.until >= until) return hit;

  const bookedDates = new Map(); // pid → sorted override dates
  for (const [d, p] of Object.entries(state.overrides)) {
    if (p == null) continue;
    if (!bookedDates.has(p)) bookedDates.set(p, []);
    bookedDates.get(p).push(d);
  }
  for (const list of bookedDates.values()) list.sort();

  const duty = new Map();
  const owners = new Map(); // date → whose fixed day it is in the round (null on extra days)
  const rounds = new Map();
  let start = START;
  const slotsAt = (d) => (state.slots && state.slots[d]) || activeRoster(state, d);
  let slots = slotsAt(START);
  let roundEnd = addDays(start, slots.length + 120); // window for "booked elsewhere in this round"
  let done = new Set();
  let owed = []; // in order of falling behind
  const bookedElsewhere = (p, d) => (bookedDates.get(p) || []).some((x) => x !== d && x >= start && x <= roundEnd);
  // stood in for someone earlier ("faqat shu kun") ≠ moved: only a LATER booking takes the owner off their day
  const bookedLater = (p, d) => (bookedDates.get(p) || []).some((x) => x > d && x <= roundEnd);
  const canStand = (p, d) => isActive(state, p, d) && !absenceOf(state, p, d);

  for (let d = START; d <= until; d = addDays(d, 1)) {
    let i = diffDays(start, d);
    if (i >= slots.length) {
      // extra days: people who still owe, then newcomers not yet on duty this round
      const extra = [...owed, ...activeRoster(state, d).filter((p) => !slots.includes(p) && !done.has(p) && !owed.includes(p))];
      if (!has(state.overrides, d) && !extra.some((p) => canStand(p, d))) {
        start = d; i = 0;
        slots = slotsAt(d);
        roundEnd = addDays(start, slots.length + 120);
        done = new Set();
        owed = owed.filter((p) => isActive(state, p, d)); // still owed from before: first in the gaps
      }
    }
    for (const p of state.defers[d] || []) if (!owed.includes(p) && isActive(state, p, d)) owed.push(p);
    rounds.set(d, { done: new Set(done), deferred: new Set(owed), start });

    const owner = i < slots.length ? slots[i] : null;
    let pick;
    if (has(state.overrides, d)) {
      pick = state.overrides[d];
    } else if (owner != null && canStand(owner, d) && !bookedLater(owner, d) && !(state.defers[d] || []).includes(owner)) {
      pick = owner;
    } else {
      const fromOwed = owed.find((p) => canStand(p, d) && p !== owner && !(state.defers[d] || []).includes(p));
      const newcomer = i >= slots.length
        ? activeRoster(state, d).find((p) => !slots.includes(p) && !done.has(p) && canStand(p, d)) : undefined;
      pick = fromOwed ?? newcomer ?? null;
    }
    duty.set(d, pick ?? null);
    owners.set(d, owner);
    if (pick != null) {
      done.add(pick);
      owed = owed.filter((p) => p !== pick);
    }
    // the owner of a gap owes the duty unless they stand on another day of this round
    if (owner != null && pick !== owner && isActive(state, owner, d) && !bookedElsewhere(owner, d) && !done.has(owner) && !owed.includes(owner)) {
      owed.push(owner);
    }
  }
  const out = { sig, until, duty, owners, rounds };
  cache.set(state, out);
  return out;
}

const horizonFor = (date) => {
  const h = addDays(todayISO(), HORIZON_DAYS);
  return date > h ? date : h;
};

/** pid on duty (null = nobody) */
export function dutyOn(state, date) {
  if (date < START) return null;
  return simulate(state, horizonFor(date)).duty.get(date) ?? null;
}

/** Whose fixed day `date` is in its round (they may not stand: swapped, away, replaced). */
export function ownerOn(state, date) {
  if (date < START) return null;
  return simulate(state, horizonFor(date)).owners.get(date) ?? null;
}

/** Last day of the round `date` belongs to (its fixed days, before any extra days). */
export function roundLastDay(state, date) {
  const sim = simulate(state, horizonFor(addDays(date, 200)));
  const r = sim.rounds.get(date);
  if (!r) return date;
  let d = date;
  while (sim.rounds.get(addDays(d, 1))?.start === r.start && sim.owners.get(addDays(d, 1)) != null) d = addDays(d, 1);
  return d;
}

/** "Everyone moved one day": `date` stays empty, each day from `date` to the end of its round goes to
 *  the next day (the last one lands on the first day of the next round, whose owner then owes). */
export function shiftFrom(state, date) {
  const last = roundLastDay(state, date);
  const plan = [];
  for (let d = date; d <= last; d = addDays(d, 1)) plan.push([addDays(d, 1), dutyOn(state, d)]);
  state.overrides[date] = null;
  for (const [d, p] of plan) state.overrides[d] = p;
  return plan.length;
}

export function nextDateOf(state, pid, from, limit = HORIZON_DAYS) {
  const sim = simulate(state, horizonFor(addDays(from, limit)));
  for (let k = 0; k < limit; k++) {
    const d = addDays(from, k);
    if (sim.duty.get(d) === pid) return d;
  }
  return null;
}

/** People who couldn't make it in this round and still owe their duty (moved to its end). */
export function waiting(state, date) {
  if (date < START) return [];
  const r = simulate(state, horizonFor(date)).rounds.get(date);
  return r ? state.order.filter((p) => r.deferred.has(p)) : [];
}

/** Keep the current round's days as they are (before the list order changes mid-round):
 *  a new order only takes effect from the next round. */
export function freezeRound(state, date) {
  const r = simulate(state, horizonFor(date)).rounds.get(date);
  if (!r) return;
  state.slots = state.slots || {};
  if (!state.slots[r.start]) state.slots[r.start] = activeRoster(state, r.start);
}

/** How far the current round is: { done, total } at the start of `date`. */
export function roundProgress(state, date) {
  const r = simulate(state, horizonFor(date)).rounds.get(date);
  const roster = activeRoster(state, date);
  return { done: r ? roster.filter((p) => r.done.has(p)).length : 0, total: roster.length };
}

// ---------- changes ----------

/** Freeze who is on duty on `date` (so later changes can't rewrite that day). */
export function freeze(state, date) {
  state.overrides[date] = dutyOn(state, date);
  return state.overrides[date];
}

/** Put `pid` (or null = nobody) on `date`. Whoever was planned keeps their place in line. */
export function putOn(state, date, pid) {
  const prev = dutyOn(state, date);
  state.overrides[date] = pid;
  return prev;
}

export function swapDates(state, d1, d2) {
  const p1 = dutyOn(state, d1);
  const p2 = dutyOn(state, d2);
  state.overrides[d1] = p2;
  state.overrides[d2] = p1;
  return { p1, p2 };
}

/** The person on `date` couldn't make it: they swap with the next day's person (E'zoza: "o'rin almashdi").
 *  Nobody else moves. No one the next day → the day stays empty and they owe the duty. */
export function defer(state, date) {
  const pid = dutyOn(state, date);
  if (pid == null) return null;
  const next = addDays(date, 1);
  // drop future bookings of theirs that were tied to this day (an earlier swap)
  for (const d of Object.keys(state.overrides)) if (d > date && state.overrides[d] === pid) delete state.overrides[d];
  if (dutyOn(state, next) != null && dutyOn(state, next) !== pid) swapDates(state, date, next);
  else emptyAndDefer(state, date);
  return pid;
}

/** Away from…to (trip, vacation): each of their days in that period is swapped with the first person
 *  after they are back (E'zoza: "o'rin almashganlar"). Call BEFORE recording the absence (it hides their days).
 *  Returns [{ from: their day, to: new day, other }]. */
export function absenceSwap(state, pid, from, to) {
  const moved = [];
  for (let guard = 0; guard < 5; guard++) {
    const d = nextDateOf(state, pid, from);
    if (!d || d > to) break;
    let e = addDays(to, 1);
    for (let k = 0; k < 30; k++, e = addDays(e, 1)) {
      const q = dutyOn(state, e);
      if (q != null && q !== pid && !absenceOf(state, q, d)) break;
    }
    const other = dutyOn(state, e);
    if (other == null) break;
    swapDates(state, d, e);
    moved.push({ from: d, to: e, other });
  }
  return moved;
}

/** Nobody on `date`; the planned person owes the duty (next gap or the end of the round). */
export function emptyAndDefer(state, date) {
  const pid = dutyOn(state, date);
  state.overrides[date] = null;
  if (pid != null) state.defers[date] = [...new Set([...(state.defers[date] || []), pid])];
  return pid;
}

/** Nobody on `date`. Calendar rule: nobody else moves; the planned person owes the duty. */
export function emptyDay(state, date) {
  return putOn(state, date, null);
}

/** Left the company: out of the list from `date` on; future bookings dropped. Their days become gaps
 *  (filled by people who owe, else E'zoza picks) — nobody else moves. */
export function removePerson(state, pid, date) {
  state.removed[pid] = date;
  for (const d of Object.keys(state.overrides)) if (d >= date && state.overrides[d] === pid) delete state.overrides[d];
  state.absences = state.absences.filter((x) => x.pid !== pid);
}

/** Back in the list (e.g. removed by mistake). */
export function restorePerson(state, pid) {
  delete state.removed[pid];
}

/** New employee: appended to the list, picked at the end of the current round. */
export function addPerson(state, name, date) {
  const pid = state.people.length;
  state.people.push(name);
  state.order.push(pid);
  state.added[pid] = date;
  return pid;
}

// ---------- name search ----------

const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k',
  л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 's',
  ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h',
};
const STOP = new Set(['ogli', 'ugli', 'uli', 'qizi', 'kizi']);

export function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[а-яёўқғҳ]/g, (c) => CYR[c] ?? c)
    .replace(/[‘’'`ʻʼ´]/g, '')
    .replace(/x/g, 'h')
    .replace(/kh/g, 'h')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokens(s) {
  return normalizeName(s).split(' ').filter((t) => t && !STOP.has(t));
}

/** pids whose name matches every token of `query` (prefix match), best first */
export function findPerson(state, query, date) {
  const q = tokens(query).filter((t) => t.length >= 2);
  if (!q.length) return [];
  const pool = new Set(activeRoster(state, date));
  const scored = [];
  state.people.forEach((name, pid) => {
    const nt = tokens(name);
    let score = 0;
    for (const t of q) {
      if (nt.includes(t)) score += 2;
      else if (nt.some((x) => x.startsWith(t))) score += 1;
      else return;
    }
    if (nt[0] && (nt[0] === q[0] || nt[0].startsWith(q[0]))) score += 1; // surname first
    if (pool.has(pid)) score += 0.5;
    scored.push({ pid, score });
  });
  scored.sort((a, b) => b.score - a.score || a.pid - b.pid);
  const top = scored.length ? scored[0].score : 0;
  return scored.filter((x) => x.score === top).map((x) => x.pid);
}
