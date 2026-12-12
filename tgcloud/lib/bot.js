// Bot flows: daily ticks, approval DM, swaps, force majeure, volunteers, commands.

import { api, BotApiError, downloadFile } from 'sdk';
import { APPROVER_ID, OWNER_ID, SUPER_ADMINS, TICK_SENDERS, REFILL_WARN_DAYS } from './config.js';
import * as S from './schedule.js';
import * as T from './texts.js';
import * as store from './store.js';
import * as L from './listfile.js';

const HTML = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

export class UserError extends Error {}

const btn = (text, data) => ({ text, callback_data: data });
// Telegram copies `text` to the clipboard on tap (Bot API copy_text, max 256 chars).
const COPY_MAX = 256;
const copyBtn = (label, html) => {
  const text = T.plain(html);
  return text.length <= COPY_MAX ? { text: label, copy_text: { text } } : null;
};
const kb = (rows) => ({ inline_keyboard: rows.filter((r) => r && r.length) });
const short = (state, pid) => (pid == null ? "yo'q" : state.people[pid].split(' ').slice(0, 2).join(' '));
const nowHM = () => new Date(Date.now() + 5 * 3600000).toISOString().slice(11, 16);

// ---------- context ----------

export async function context(actor) {
  const state = await store.loadState();
  const links = await store.linkMap();
  return { state, links, today: S.todayISO(), actor };
}

export async function isAdmin(c, userId = c.actor) {
  return SUPER_ADMINS.includes(userId);
}

async function requireAdmin(c) {
  if (!(await isAdmin(c))) throw new UserError("Bu bot faqat E'zoza uchun.");
}

async function quiet(promise) {
  try {
    return await promise;
  } catch (e) {
    if (e instanceof BotApiError) {
      if (!/not modified/.test(e.description || '')) console.warn(e.method, e.code, e.description);
      return null;
    }
    throw e;
  }
}

// ---------- sending ----------

async function sendToApprover(text, reply_markup) {
  for (const id of [...new Set([APPROVER_ID, OWNER_ID])]) {
    const prefix = id === APPROVER_ID ? '' : "<i>Tasdiqlovchiga yetkazib bo'lmadi (botga /start bosmagan), shuning uchun sizga yuborildi.</i>\n\n";
    try {
      return await api.sendMessage({ chat_id: id, text: prefix + text, reply_markup, ...HTML });
    } catch (e) {
      if (!(e instanceof BotApiError) || (e.code !== 403 && e.code !== 400)) throw e;
      console.warn('approver DM failed', id, e.description);
    }
  }
  return null;
}

/**
 * Send an announcement. With a connected group (/ulash) and no `toChat`, it goes to the group.
 * Otherwise E'zoza gets the ready text as a clean standalone message to forward or copy.
 */
async function postGroup(c, text, reply_markup, toChat) {
  if (c.state.groupId && !toChat) return api.sendMessage({ chat_id: c.state.groupId, text, reply_markup, ...HTML });
  const chat = toChat || (SUPER_ADMINS.includes(c.actor) ? c.actor : APPROVER_ID);
  const copy = copyBtn('📋 Nusxalash', text);
  const m = await api.sendMessage({ chat_id: chat, text, ...HTML, ...(copy ? { reply_markup: kb([[copy]]) } : {}) });
  return { ...m, notInGroup: true };
}

async function save(c) {
  await store.saveState(c.state);
}

async function log(c, action, text) {
  await store.logHistory(c.actor, action, text);
}

// ---------- approval DM ----------

function mainKeyboard(c, date, day) {
  const { state, today } = c;
  const pid = S.dutyOn(state, date);
  if (day.status === 'approved') {
    return date >= today ? kb([[btn('🤒 Kela olmaydi', `fm:${date}`)]]) : kb([]);
  }
  if (day.status === 'none' || pid == null) return kb([[btn("✍️ Odam qo'yish", `sn:${date}`)]]);
  const rows = [];
  if (date === today) {
    const copy = copyBtn('📋 Nusxalash', T.groupMorning(state, c.links, pid, date));
    if (state.groupId) rows.push([btn('✅ Guruhga yuborish', `ok:${date}`), copy || btn('📋 Matnni olish', `tx:${date}`)]);
    else rows.push(copy ? [copy, btn('✅ Yubordim', `dn:${date}`)] : [btn('✅ Tayyor matnni olish', `ok:${date}`)]);
  }
  rows.push([btn('🔁 Boshqa odam', `sw:${date}`), btn('🤒 Kela olmaydi', `fm:${date}`)]);
  return kb(rows);
}

function renderMain(c, date, day) {
  return { text: T.dmMain(c.state, c.links, date, c.today, day), reply_markup: mainKeyboard(c, date, day) };
}

/** Re-render the date's approval DM (and the pressed message, if another one). */
async function refreshDM(c, date, pressed) {
  const day = await store.getDay(date);
  const { text, reply_markup } = renderMain(c, date, day);
  const targets = [];
  if (day.dmMsg) targets.push([day.dmChat, day.dmMsg]);
  if (pressed && !(pressed.chat.id === day.dmChat && pressed.message_id === day.dmMsg) && pressed.chat.type === 'private') {
    targets.push([pressed.chat.id, pressed.message_id]);
  }
  for (const [chat_id, message_id] of targets) {
    await quiet(api.editMessageText({ chat_id, message_id, text, reply_markup, ...HTML }));
  }
}

async function editPressed(msg, text, reply_markup) {
  await quiet(api.editMessageText({ chat_id: msg.chat.id, message_id: msg.message_id, text, reply_markup, ...HTML }));
}

// ---------- core actions ----------

/** After a change to `date`: persist, announce a replacement if the day was already announced, refresh DMs. */
async function afterChange(c, date, { oldPid, reason, oldNewDate, alsoRefresh = [], pressed } = {}) {
  await save(c);
  const day = await store.getDay(date);
  const newPid = S.dutyOn(c.state, date);
  if (day.status === 'approved' && date === c.today && newPid !== day.pid) {
    if (newPid == null) {
      await postGroup(c, T.groupNone());
      await store.patchDay(date, { status: 'none', pid: null });
    } else {
      c.state.overrides[date] = newPid;
      await save(c);
      const m = await postGroup(c, T.groupReplacement(c.state, c.links, newPid));
      await store.patchDay(date, { pid: newPid, groupMsg: m.message_id });
    }
  } else if (day.status === 'none' && newPid != null) {
    await store.patchDay(date, { status: 'pending' });
  }
  await refreshDM(c, date, pressed);
  for (const d of alsoRefresh) if (d && d !== date) await refreshDM(c, d);
}

export async function approve(c, date, pressed, asText = false, markOnly = false) {
  await requireAdmin(c);
  if (date !== c.today) throw new UserError("Faqat bugungi navbatchini e'lon qilish mumkin.");
  const pid = S.dutyOn(c.state, date);
  if (pid == null) throw new UserError("Bugun navbatchi yo'q.");
  const day = await store.getDay(date);
  if (day.status === 'approved') throw new UserError("Bugungi navbatchi allaqachon e'lon qilingan.");
  c.state.overrides[date] = pid; // freeze the approved person
  const m = markOnly ? { notInGroup: true }
    : await postGroup(c, T.groupMorning(c.state, c.links, pid, date), undefined, asText ? c.actor : undefined);
  await save(c);
  await store.patchDay(date, { status: 'approved', pid, approvedBy: c.actor, groupMsg: m.notInGroup ? null : m.message_id });
  await log(c, 'approve', `${S.fmtDate(date)}: ${c.state.people[pid]} e'lon qilindi (${nowHM()})`);
  await refreshDM(c, date, pressed);
  if (markOnly) return 'Belgilandi';
  return m.notInGroup ? "Matn yuborildi — guruhga forward qiling yoki nusxalang" : 'Guruhga yuborildi';
}

export async function swap(c, d1, d2, pressed, reason) {
  await requireAdmin(c);
  if (d1 < c.today || d2 < c.today) throw new UserError("O'tgan kunlarni o'zgartirib bo'lmaydi.");
  const { p1, p2 } = S.swapDates(c.state, d1, d2);
  await log(c, 'swap', `${S.fmtDate(d1)} ↔ ${S.fmtDate(d2)}: ${T.nameOf(c.state, p1) ?? "yo'q"} ↔ ${T.nameOf(c.state, p2) ?? "yo'q"}`);
  await afterChange(c, d1, { oldPid: p1, reason, oldNewDate: d2, alsoRefresh: [d2], pressed });
  return `Almashtirildi: ${short(c.state, p2)} ↔ ${short(c.state, p1)}`;
}

export async function placePerson(c, date, pid, mode, pressed) {
  await requireAdmin(c);
  if (date < c.today) throw new UserError("O'tgan kunni o'zgartirib bo'lmaydi.");
  const prev = S.dutyOn(c.state, date);
  if (prev === pid) throw new UserError(`${short(c.state, pid)} shu kuni allaqachon navbatchi.`);
  if (mode === 's') {
    const d2 = S.nextDateOf(c.state, pid, S.addDays(date, 1));
    if (!d2) throw new UserError('Bu odamning keyingi navbati topilmadi.');
    return swap(c, date, d2, pressed);
  }
  S.putOn(c.state, date, pid);
  if (mode === 'd' && prev != null) c.state.defers[date] = [...new Set([...(c.state.defers[date] || []), prev])];
  await log(c, 'put', `${S.fmtDate(date)}: ${T.nameOf(c.state, pid)} qo'yildi` +
    (prev != null ? ` (${T.nameOf(c.state, prev)} o'rniga${mode === 'd' ? ', u aylana oxirida' : ''})` : ''));
  await afterChange(c, date, { oldPid: prev, pressed });
  return "Qo'yildi";
}

export async function setNone(c, date, mode, reason, pressed) {
  await requireAdmin(c);
  const prev = S.dutyOn(c.state, date);
  if (mode === 's') S.emptyDay(c.state, date);
  else S.emptyAndDefer(c.state, date);
  const day = await store.getDay(date);
  if (day.status !== 'approved') await store.patchDay(date, { status: 'none', pid: null });
  const later = prev != null ? S.nextDateOf(c.state, prev, S.addDays(date, 1)) : null;
  await log(c, 'none', `${S.fmtDate(date)}: navbatchi yo'q` + (prev != null ? ` (${T.nameOf(c.state, prev)} ${later ? S.fmtDate(later) : 'keyinroq'} turadi)` : ''));
  await afterChange(c, date, { oldPid: prev, reason, alsoRefresh: [S.addDays(date, 1)], pressed });
  return 'Saqlandi';
}

export async function nextPerson(c, date, pressed) {
  await requireAdmin(c);
  const sick = S.defer(c.state, date);
  await log(c, 'next', `${S.fmtDate(date)}: ${T.nameOf(c.state, sick)} kela olmadi → ${T.nameOf(c.state, S.dutyOn(c.state, date))}; u navbatini keyinroq o'taydi`);
  await afterChange(c, date, { oldPid: sick, alsoRefresh: [S.addDays(date, 1)], pressed });
  return 'Keyingi odam qo\'yildi';
}

export async function debtorToday(c, date, pid, pressed) {
  await requireAdmin(c);
  const day = await store.getDay(date);
  if (day.status === 'approved') throw new UserError("Bu kun allaqachon e'lon qilingan.");
  S.putOn(c.state, date, pid);
  await log(c, 'debtor', `${S.fmtDate(date)}: navbati qolgan ${T.nameOf(c.state, pid)} qo'yildi`);
  await afterChange(c, date, { alsoRefresh: [S.addDays(date, 1)], pressed });
  return "Qo'yildi";
}

// ---------- menus (edit the pressed DM) ----------

export async function showSwapMenu(c, date, pressed) {
  await requireAdmin(c);
  const pid = S.dutyOn(c.state, date);
  const rows = [];
  // people who still owe a turn (were sick etc.) come first
  for (const w of S.waiting(c.state, date).slice(0, 3)) rows.push([btn(`${short(c.state, w)} (navbati qolgan)`, `db:${date}:${w}`)]);
  for (let k = 1; k <= 6; k++) {
    const d = S.addDays(date, k);
    const p = S.dutyOn(c.state, d);
    if (p != null) rows.push([btn(`${short(c.state, p)} (${S.fmtDate(d)} navbatchisi)`, `sx:${date}:${d}`)]);
  }
  rows.push([btn('✍️ Boshqa odam ism familiyasini yozish', `sn:${date}`)]);
  rows.push([btn('↩️ Orqaga', `bk:${date}`)]);
  await editPressed(pressed, `<b>${T.dmHeading(date, c.today)}</b>\n${T.bold(c.state, pid)} o'rniga kim tursin?` +
    `\n\nKeyingi kunlardagi odamni tanlasangiz, ikkalasining kuni almashadi.`, kb(rows));
}

/** Swaps made because someone is away: one line each for E'zoza. */
export function movedText(c, pid, moved) {
  if (!moved.length) return "Bu kunlarga uning navbati to'g'ri kelmaydi — hech narsa o'zgarmadi.";
  return moved.map((m) => `${S.fmtDay(m.from)} o'rniga ${T.bold(c.state, m.other)} turadi, ${T.esc(short(c.state, pid))} esa ${S.fmtDay(m.to)} da (o'rin almashdi).`).join('\n');
}
function movedLog(c, moved) {
  return moved.map((m) => `; ${S.fmtDate(m.from)} ↔ ${S.fmtDate(m.to)} (${T.nameOf(c.state, m.other)})`).join('');
}

/** When would `pid` stand if `change` were applied to a copy of the state? */
function dateAfter(c, date, pid, change) {
  const copy = structuredClone(c.state);
  change(copy);
  return S.nextDateOf(copy, pid, S.addDays(date, 1));
}

/** 🚪 — confirm: off the list from `date`, and who stands instead. */
async function showLeft(c, date, pid, pressed) {
  await requireAdmin(c);
  const sim = structuredClone(c.state);
  S.removePerson(sim, pid, date);
  const next = S.dutyOn(sim, date);
  await editPressed(pressed, `<b>${T.dmHeading(date, c.today)}</b>\n${T.bold(c.state, pid)} ishdan ketgan — ro'yxatdan chiqariladi.\n\nO'rniga kim tursin?`, kb([
    [btn(next != null ? `✅ Chiqarish, o'rniga: ${short(sim, next)} (navbati qolgan)` : "⬜ Chiqarish, bu kuni hech kim", `lx:${date}:${pid}:n`)],
    [btn('✍️ Chiqarish va boshqa odamni yozish', `lx:${date}:${pid}:w`)],
    [btn('↩️ Orqaga', `bk:${date}`)],
  ]));
}

async function leftJob(c, date, pid, mode, pressed) {
  await requireAdmin(c);
  if (!S.activeRoster(c.state, date).includes(pid)) throw new UserError("U allaqachon ro'yxatda yo'q.");
  S.removePerson(c.state, pid, date);
  await log(c, 'chiqar', `${c.state.people[pid]} ishdan ketgan, ${S.fmtDate(date)} dan ro'yxatdan chiqarildi`);
  await afterChange(c, date, { alsoRefresh: [S.addDays(date, 1)], pressed });
  if (mode === 'w') {
    await store.setKV(`pending:${c.actor}`, { type: 'place', at: Date.now(), date });
    await api.sendMessage({ chat_id: c.actor, text: `${S.fmtDay(date)} uchun kimni qo'yamiz? Ism familiyasini yozing.`, reply_markup: { force_reply: true } });
  }
  return "Ro'yxatdan chiqarildi";
}

/** 🤒 — the planned person can't come (sick, trip, anything). No reason is asked or posted. */
export async function showCantCome(c, date, pressed) {
  await requireAdmin(c);
  const pid = S.dutyOn(c.state, date);
  const who = T.esc(short(c.state, pid));
  const next = S.dutyOn(c.state, S.addDays(date, 1));
  const rows = [];
  if (next != null) rows.push([btn(`⏭ Keyingisi tursin: ${short(c.state, next)}`, `fo:${date}:n`)]);
  rows.push([btn('✍️ Boshqa odam ism familiyasini yozish', `sn:${date}`)]);
  const later = dateAfter(c, date, pid, (st) => S.emptyDay(st, date));
  rows.push([btn(`⬜ Bu kuni hech kim (${short(c.state, pid)} ${later ? S.fmtDate(later) : 'keyin'} turadi)`, `nx:${date}:s`)]);
  rows.push([btn('🚪 Ishdan ketgan', `lv:${date}:${pid}`)]);
  rows.push([btn('↩️ Orqaga', `bk:${date}`)]);
  const text = `<b>${T.dmHeading(date, c.today)}</b>\n${T.bold(c.state, pid)} kela olmaydi. O'rniga kim tursin?` +
    `\n\n${who} ro'yxatdan chiqmaydi, navbatini keyinroq o'taydi. Guruhga sabab yozilmaydi.`;
  if (pressed) await editPressed(pressed, text, kb(rows));
  else await api.sendMessage({ chat_id: c.actor, text, reply_markup: kb(rows), ...HTML });
}

export async function showPlaceMenu(c, date, pid, target, chatId) {
  const prev = S.dutyOn(c.state, date);
  const d2 = S.nextDateOf(c.state, pid, S.addDays(date, 1));
  const rows = [];
  if (d2 && prev != null) rows.push([btn(`🔄 Almashsin (${short(c.state, prev)} ${S.fmtDate(d2)} turadi)`, `sp:${date}:${pid}:s`)]);
  const later = prev != null && dateAfter(c, date, prev, (st) => S.putOn(st, date, pid));
  rows.push([btn(prev != null ? `📌 Faqat shu kun (${short(c.state, prev)} ${later ? S.fmtDate(later) : 'keyin'} turadi)` : "📌 Qo'yish", `sp:${date}:${pid}:p`)]);
  rows.push([btn('↩️ Orqaga', `bk:${date}`)]);
  const text = `<b>${T.dmHeading(date, c.today)}</b>\n${T.bold(c.state, pid)}` +
    (prev != null ? ` — ${T.bold(c.state, prev)} o'rniga.` : '.');
  if (target) await editPressed(target, text, kb(rows));
  else if (chatId) await api.sendMessage({ chat_id: chatId, text, reply_markup: kb(rows), ...HTML });
  else await sendToApprover(text, kb(rows));
}

// ---------- ticks ----------

export async function morningTick(c, date) {
  if (date !== c.today) return;
  const day = await store.getDay(date);
  if (day.morningDone) return;
  const status = day.status === 'new' ? 'pending' : day.status;
  // Freeze today's person: later changes to the rotation never rewrite this day.
  if (!Object.prototype.hasOwnProperty.call(c.state.overrides, date)) {
    const frozen = S.freeze(c.state, date);
    await save(c);
    await store.setKV(`frozen:${date}`, frozen);
  }
  const { text, reply_markup } = renderMain(c, date, { ...day, status });
  const m = await sendToApprover(text, reply_markup);
  if (m) await askYesterday(c, date);
  // Only mark the morning as done once someone actually got the DM (so a later tick can retry).
  if (m) await store.patchDay(date, { morningDone: true, status, dmChat: m.chat.id, dmMsg: m.message_id });
  await refillCheck(c);
}

/**
 * Yesterday's person was never marked as announced (✅) — maybe E'zoza posted it herself, maybe she forgot.
 * Ask once; no answer = it happened (nothing changes).
 */
async function askYesterday(c, date) {
  const y = S.addDays(date, -1);
  const yd = await store.getDay(y);
  if (yd.status !== 'pending' || !yd.morningDone || (await store.getKV(`asked:${y}`))) return;
  const pid = S.dutyOn(c.state, y);
  if (pid == null) return;
  await store.setKV(`asked:${y}`, true);
  await sendToApprover(`Kecha, ${S.fmtDay(y)}, navbatchi ${T.bold(c.state, pid)} edi — guruhga e'lon qilinganmi?`,
    kb([[btn('✅ Ha, turdi', `yd:${y}:y`), btn("❌ Yo'q, turmadi", `yd:${y}:n`)]]));
}

/** "Kecha X turgan edi" — who actually did the duty on a past day `d`, as a change (nothing is saved here).
 *  Calendar rule — nobody else moves:
 *  late:  X's own day was a few days earlier and not announced → X counts on `d`, not on that day;
 *  early: X's own day is still ahead → the owner of `d` takes it (they swapped);
 *  same:  X was the planned person anyway.
 *  In both changes the owner of `d` stands on the date the preview shows. Returns { plan, st }. */
export async function stoodChange(c, d, pid) {
  const st = structuredClone(c.state);
  const planned = S.dutyOn(st, d);
  if (planned === pid) return { plan: { kind: 'same' }, st };
  let own = null;
  for (let k = 1; k <= 14 && !own; k++) if (S.dutyOn(st, S.addDays(d, -k)) === pid) own = S.addDays(d, -k);
  if (own && (await store.getDay(own)).status === 'approved') own = null;
  st.overrides[d] = pid;
  if (own) {
    st.overrides[own] = null;
    return { plan: { kind: 'late', own, planned, plannedNext: planned == null ? null : S.nextDateOf(st, planned, c.today) }, st };
  }
  const dx = S.nextDateOf(c.state, pid, c.today);
  if (dx && planned != null) st.overrides[dx] = planned;
  return { plan: { kind: 'early', dx, planned, plannedNext: planned == null ? null : S.nextDateOf(st, planned, c.today) }, st };
}

export async function stoodInstead(c, d, pid, pressed) {
  await requireAdmin(c);
  if (d >= c.today) throw new UserError("Bu kun hali o'tmagan.");
  const { plan, st } = await stoodChange(c, d, pid);
  c.state = st;
  if (plan.kind === 'late') await store.patchDay(plan.own, { status: 'none', pid: null });
  await store.patchDay(d, { status: 'approved', pid });
  await log(c, 'stood', `${S.fmtDate(d)}: ${T.nameOf(st, pid)} turgan` +
    (plan.kind === 'late' ? ` (o'z kuni ${S.fmtDate(plan.own)} edi)` : '') +
    (plan.planned != null && plan.kind !== 'same' ? `; ${T.nameOf(st, plan.planned)} ${plan.plannedNext ? S.fmtDate(plan.plannedNext) : 'keyinroq'} turadi` : ''));
  await afterChange(c, c.today, { alsoRefresh: [S.addDays(c.today, 1), plan.dx, plan.plannedNext] });
  const t = S.dutyOn(st, c.today);
  await editPressed(pressed, `${S.fmtDay(d)}: ${T.bold(st, pid)} — turdi ✅\nBugun: ${t == null ? "navbatchi yo'q" : T.bold(st, t)}`, kb([]));
  return 'Saqlandi';
}

/** Answer to askYesterday. "No" → yesterday counts as empty; that person stands next (today if it's still open). */
export async function answerYesterday(c, y, yes, pressed) {
  await requireAdmin(c);
  const pid = S.dutyOn(c.state, y);
  if (yes) {
    await store.patchDay(y, { status: 'approved', pid });
    await editPressed(pressed, `${S.fmtDay(y)}: ${T.bold(c.state, pid)} — turdi ✅`, kb([]));
    return 'Belgilandi';
  }
  if (pid == null) throw new UserError("Bu kun allaqachon bo'sh.");
  c.state.overrides[y] = null;
  const today = await store.getDay(c.today);
  // today's morning freeze is not a decision — let the rotation pick again (the owed person comes first)
  if (today.status !== 'approved' && c.state.overrides[c.today] === (await store.getKV(`frozen:${c.today}`))) delete c.state.overrides[c.today];
  await store.patchDay(y, { status: 'none', pid: null });
  await log(c, 'missed', `${S.fmtDate(y)}: ${T.nameOf(c.state, pid)} turmagan (e'lon qilinmagan)`);
  await afterChange(c, c.today, { alsoRefresh: [S.addDays(c.today, 1)] });
  if (today.status !== 'approved' && today.morningDone) await refreshDM(c, c.today);
  const next = S.nextDateOf(c.state, pid, c.today);
  await editPressed(pressed, `${S.fmtDay(y)}: ${T.bold(c.state, pid)} turmagan.\nU ${next === c.today ? 'bugun' : S.fmtDay(next)} turadi.`, kb([]));
  return 'Saqlandi';
}

export async function eveningTick(c, date) {
  if (date !== c.today) return;
  const day = await store.getDay(date);
  if (day.eveningDone) return;
  await store.patchDay(date, { eveningDone: true });
  const tomorrow = S.addDays(date, 1);
  if (day.status === 'approved') {
    // already announced this morning — no second group message
  } else if (c.state.groupId && day.status !== 'none' && S.dutyOn(c.state, date) != null) {
    const r = renderMain(c, date, day);
    const m = await sendToApprover("Eslatma: bugungi navbatchi hali e'lon qilinmagan.\n\n" + r.text, r.reply_markup);
    if (m) await store.patchDay(date, { dmChat: m.chat.id, dmMsg: m.message_id });
  }
  const tday = await store.getDay(tomorrow);
  const r = renderMain(c, tomorrow, tday);
  const m = await sendToApprover(r.text, r.reply_markup);
  if (m) await store.patchDay(tomorrow, { dmChat: m.chat.id, dmMsg: m.message_id });
}

async function refillCheck(c) {
  const until = c.state.ticksUntil;
  if (!until || c.state.refillWarnedOn === c.today) return;
  const left = S.diffDays(c.today, until);
  if (left > REFILL_WARN_DAYS) return;
  c.state.refillWarnedOn = c.today;
  await save(c);
  await quiet(api.sendMessage({
    chat_id: OWNER_ID, ...HTML,
    text: `Rejalashtirilgan tick'lar ${S.fmtDay(until)} gacha qoldi (${left} kun).\n` +
      '<code>cd ~/personal_project/navbat-bot && ../moviehub/.venv/bin/python -I scripts/schedule_ticks.py @' +
      `${await botUsername()}</code>`,
  }));
}

// ---------- commands ----------

let cachedUsername = null;
export async function botUsername() {
  if (!cachedUsername) cachedUsername = (await api.getMe()).username;
  return cachedUsername;
}

function reply(msg, text, extra = {}) {
  return api.sendMessage({
    chat_id: msg.chat.id, text, ...HTML,
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
    ...extra,
  });
}

function resolveOne(c, query, date) {
  const found = S.findPerson(c.state, query, date || c.today);
  if (!found.length) throw new UserError(`“${T.esc(query)}” topilmadi.`);
  if (found.length > 1) {
    throw new UserError(`Bir nechta odam mos keldi, aniqroq yozing:\n` + found.slice(0, 10).map((p) => '• ' + T.esc(c.state.people[p])).join('\n'));
  }
  return found[0];
}

/** Split "<name words> <date or range> [rest]" */
function splitNameDate(c, words, range) {
  for (let i = 1; i < words.length; i++) {
    const parsed = range ? S.parseRange(words[i], c.today) : S.parseDate(words[i], c.today);
    if (parsed) return { name: words.slice(0, i).join(' '), when: parsed, rest: words.slice(i + 1).join(' ') };
  }
  return { name: words.join(' '), when: null, rest: '' };
}

const HELP = `<b>Navbatchilik boti</b>

/bugun — bugungi navbatchi
/ertaga — ertangi navbatchi
/hafta — keyingi 7 kun
/yoq Familiya Ism — ro'yxatdan chiqarish (ishdan ketgan va h.k.), o'rniga keyingisi turadi
/almashtir Karimov Bilolni Fozilov Fazliddinga — ikkalasining navbatini almashtirish
/qosh Familiya Ism Otasining ismi — yangi xodim
/royxat — yangi ro'yxat yuklash (Excel yoki matn)
/qoidalar — bot amal qiladigan qoidalar (yozib qo'shasiz: «bundan keyin …»)

Oddiy so'z bilan ham yozish mumkin: «kecha Ramazon aka turgan edi», «ertaga Karimov kasal». Tushunmagan joyini bot so'raydi.

Guruhga chiqadigan xabar matnini o'zgartirish: /shablon`;

export async function handleCommand(msg, cmd, args, rawArgs) {
  const c = await context(msg.from.id);
  const t = c.today;
  switch (cmd) {
    case 'start':
    case 'help':
    case 'yordam':
      if (cmd === 'start' && msg.chat.type === 'private' && SUPER_ADMINS.includes(msg.from.id)) await quiet(setupCommands());
      return reply(msg, HELP);

    case 'bugun':
    case 'ertaga': {
      const d = cmd === 'bugun' ? t : S.addDays(t, 1);
      const pid = S.dutyOn(c.state, d);
      const day = await store.getDay(d);
      const status = day.status === 'approved' ? " (e'lon qilingan)" : '';
      return reply(msg, `${T.dmHeading(d, t)}: ${T.bold(c.state, pid)}${status}`);
    }

    case 'hafta': {
      const pr = S.roundProgress(c.state, t);
      const lines = [`<b>Keyingi 7 kun</b> (${pr.total} kishidan ${pr.done} tasi o'tagan)`];
      for (let k = 0; k < 7; k++) {
        const d = S.addDays(t, k);
        const pid = S.dutyOn(c.state, d);
        const abs = pid != null && S.absenceOf(c.state, pid, d);
        lines.push(`${S.fmtDate(d)} ${S.weekday(d).slice(0, 3)} — ${pid == null ? "<i>yo'q</i>" : T.esc(c.state.people[pid])}${abs ? ` (${T.REASONS[abs.reason] || T.esc(abs.reason)})` : ''}`);
      }
      return reply(msg, lines.join('\n'));
    }

    case 'navbat': {
      if (!rawArgs) return reply(msg, 'Yozing: /navbat Familiya');
      const pids = S.findPerson(c.state, rawArgs, t).slice(0, 5);
      if (!pids.length) return reply(msg, `“${T.esc(rawArgs)}” topilmadi.`);
      const lines = pids.map((p) => {
        const d = S.nextDateOf(c.state, p, t);
        return `${T.esc(c.state.people[p])}: ${d ? S.fmtDay(d) : 'topilmadi'}`;
      });
      return reply(msg, lines.join('\n'));
    }

    case 'vazifalar':
      return reply(msg, T.tasksText());

    case 'bekor':
      await store.delKV(`pending:${msg.from.id}`);
      await store.delKV(`dialog:${msg.from.id}`);
      return reply(msg, 'Bekor qilindi.');

    case 'qarzdorlar': {
      await requireAdmin(c);
      const w = S.waiting(c.state, t);
      if (!w.length) return reply(msg, "Hech kimning navbati qolmagan.");
      return reply(msg, '<b>Navbatini keyinroq o\'taydiganlar</b>\n' + w.map((p) => `• ${T.esc(c.state.people[p])} — ${S.fmtDay(S.nextDateOf(c.state, p, t) || t)}`).join('\n'));
    }

    case 'tarix': {
      await requireAdmin(c);
      const rows = await store.recentHistory(10);
      if (!rows.length) return reply(msg, "Hali o'zgarish yo'q.");
      const fmt = (at) => {
        const d = new Date((at instanceof Date ? at.getTime() : at * 1000) + 5 * 3600000).toISOString();
        return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`;
      };
      return reply(msg, '<b>Oxirgi o\'zgarishlar</b>\n' + rows.map((r) => `${fmt(r.at)} — ${T.esc(r.payload?.text || r.action)}`).join('\n'));
    }

    // ----- admin -----

    case 'ulash': {
      if (msg.chat.type === 'private') return reply(msg, 'Bu buyruqni guruhning o\'zida yozing.');
      await requireAdmin(c);
      c.state.groupId = msg.chat.id;
      await save(c);
      await setupGroupCommands(msg.chat.id);
      await log(c, 'ulash', `E'lonlar guruhi: ${msg.chat.title || msg.chat.id}`);
      return reply(msg, "Tayyor: navbatchilik e'lonlari shu guruhga yuboriladi.");
    }

    case 'almash': {
      await requireAdmin(c);
      const d1 = S.parseDate(args[0], t);
      const d2 = S.parseDate(args[1], t);
      if (!d1 || !d2) throw new UserError('Format: /almash 05.12 12.12');
      return reply(msg, await swap(c, d1, d2));
    }

    case 'qoy': {
      await requireAdmin(c);
      const d = S.parseDate(args[0], t);
      if (!d || args.length < 2) throw new UserError('Format: /qoy 05.12 Familiya');
      const pid = resolveOne(c, args.slice(1).join(' '), d);
      await showPlaceMenu(c, d, pid, null, msg.chat.id);
      return null;
    }

    case 'sur': {
      await requireAdmin(c);
      const d = S.parseDate(args[0], t);
      const n = parseInt(args[1], 10);
      if (!d || !n || Math.abs(n) > 30) throw new UserError('Format: /sur 03.12 -1  (manfiy — oldinga, musbat — keyinga)');
      if (d < t) throw new UserError("O'tgan kunni o'zgartirib bo'lmaydi.");
      const dropped = [];
      for (let i = 0; i < Math.abs(n); i++) {
        if (n < 0) {
          const p = S.defer(c.state, d);
          if (p != null) dropped.push(p);
        } else S.emptyDay(c.state, S.addDays(d, i));
      }
      await log(c, 'sur', `${S.fmtDate(d)} dan ${n > 0 ? `${n} kun keyinga` : `${-n} kun oldinga`} surildi` + (dropped.length ? `; aylana oxiriga: ${dropped.map((p) => c.state.people[p]).join(', ')}` : ''));
      await afterChange(c, d, { alsoRefresh: [S.addDays(d, 1)] });
      return reply(msg, `Surildi. ${S.fmtDay(d)}: ${T.bold(c.state, S.dutyOn(c.state, d))}` +
        (dropped.length ? `\nKeyinroq turadiganlar: ${dropped.map((p) => T.esc(c.state.people[p])).join(', ')}` : ''));
    }

    case 'yoq': {
      await requireAdmin(c);
      const { name, when, rest } = splitNameDate(c, args, true);
      if (!when) {
        if (!rawArgs) throw new UserError("Format: /yoq Familiya Ism  (ro'yxatdan chiqarish)\nyoki /yoq Familiya 10.12-24.12  (vaqtincha yo'q)");
        return askRemove(c, msg, resolveOne(c, rawArgs));
      }
      const pid = resolveOne(c, name, when.from);
      const r = rest ? T.reasonCode(rest) : 'b';
      const moved = S.absenceSwap(c.state, pid, when.from, when.to); // their days are found before the absence hides them
      c.state.absences.push({ pid, from: when.from, to: when.to, reason: r === 'b' && rest ? rest : r });
      await log(c, 'yoq', `${c.state.people[pid]}: ${S.fmtDate(when.from)}–${S.fmtDate(when.to)} ${rest}` + movedLog(c, moved));
      await afterChange(c, c.today, { alsoRefresh: [S.addDays(c.today, 1)] });
      return reply(msg, `Saqlandi: ${T.bold(c.state, pid)}, ${S.fmtDate(when.from)}–${S.fmtDate(when.to)}.\n` + movedText(c, pid, moved) +
        `\nKeyingi navbati: ${S.fmtDay(S.nextDateOf(c.state, pid, t) || t)}.`);
    }

    case 'royxat':
    case 'ruyxat': {
      await requireAdmin(c);
      if (rawArgs) return proposeList(c, msg, L.namesFromText(rawArgs));
      await store.setKV(`pending:${c.actor}`, { type: 'list', at: Date.now() });
      return reply(msg, "Yangi ro'yxatni yuboring: Excel fayl (.xlsx) yoki matn — har qatorda bitta F.I.Sh.\n" +
        "Bot eski ro'yxat bilan solishtirib, nima o'zgarishini ko'rsatadi va tasdiqlashingizni so'raydi. Bekor qilish: /bekor");
    }

    case 'shablon': {
      await requireAdmin(c);
      if (rawArgs) return setTemplate(c, msg, rawArgs);
      await store.setKV(`pending:${msg.from.id}`, { type: 'template', at: Date.now() });
      const cur = c.state.templates?.morning || T.DEFAULT_MORNING;
      return reply(msg, '<b>Guruhga chiqadigan xabar shabloni</b>\n\n' + `<pre>${T.esc(cur)}</pre>\n\n` +
        "Yangisini shu xabarga javob qilib yozing. Ishlatsa bo'ladi:\n{ism} — navbatchi (ulangan bo'lsa tag bilan)\n{sana} — 05.12\n{kun} — Juma\n\n" +
        'Masalan: <code>{ism}, bugun navbatchisiz.</code>\nAsliga qaytarish: /shablon standart · Bekor: /bekor',
        { reply_markup: { force_reply: true, selective: true } });
    }

    case 'almashtir': {
      await requireAdmin(c);
      const pair = parseTwoNames(c, args);
      if (!pair) throw new UserError('Format: /almashtir Karimov Bilolni Fozilov Fazliddinga');
      const [a, b] = pair;
      const dA = S.nextDateOf(c.state, a, t);
      const dB = S.nextDateOf(c.state, b, t);
      if (!dA || !dB) throw new UserError('Navbat sanasi topilmadi.');
      await swap(c, dA, dB);
      return reply(msg, `Almashtirildi:\n• ${S.fmtDay(dA)} — ${T.bold(c.state, b)}\n• ${S.fmtDay(dB)} — ${T.bold(c.state, a)}`);
    }

    case 'yoqlar': {
      await requireAdmin(c);
      if (!c.state.absences.length) return reply(msg, "Yo'qliklar kiritilmagan.");
      return reply(msg, c.state.absences.map((a, i) => `${i + 1}. ${T.esc(c.state.people[a.pid])} — ${S.fmtDate(a.from)}–${S.fmtDate(a.to)} ${T.esc(T.REASONS[a.reason] || a.reason)}`).join('\n') + '\n\nO\'chirish: /yoq_bekor N');
    }

    case 'yoq_bekor': {
      await requireAdmin(c);
      const i = parseInt(args[0], 10) - 1;
      const a = c.state.absences[i];
      if (!a) throw new UserError('Raqam noto\'g\'ri. /yoqlar');
      c.state.absences.splice(i, 1);
      await save(c);
      await log(c, 'yoq_bekor', `${c.state.people[a.pid]}: ${S.fmtDate(a.from)}–${S.fmtDate(a.to)} o'chirildi`);
      return reply(msg, "O'chirildi.");
    }

    case 'qarz_bekor': {
      await requireAdmin(c);
      const pid = resolveOne(c, rawArgs);
      if (!S.waiting(c.state, t).includes(pid)) throw new UserError('U bu ro\'yxatda yo\'q.');
      for (const d of Object.keys(c.state.defers)) c.state.defers[d] = c.state.defers[d].filter((x) => x !== pid);
      await save(c);
      await log(c, 'qarz_bekor', `${c.state.people[pid]} qarzi o'chirildi`);
      return reply(msg, "O'chirildi.");
    }

    case 'chiqar': {
      await requireAdmin(c);
      const { name, when } = splitNameDate(c, args, false);
      const pid = resolveOne(c, name);
      const today = await store.getDay(t);
      const from = when || (today.status === 'approved' ? S.addDays(t, 1) : t);
      if (from < t) throw new UserError("O'tgan kundan chiqarib bo'lmaydi.");
      S.removePerson(c.state, pid, from);
      await log(c, 'chiqar', `${c.state.people[pid]} ${S.fmtDate(from)} dan ro'yxatdan chiqarildi`);
      await afterChange(c, from);
      return reply(msg, `${T.bold(c.state, pid)} ${S.fmtDay(from)} dan ro'yxatdan chiqarildi. ${S.fmtDay(from)}: ${T.bold(c.state, S.dutyOn(c.state, from))}`);
    }

    case 'qosh': {
      await requireAdmin(c);
      if (!rawArgs || rawArgs.split(/\s+/).length < 2) throw new UserError('Format: /qosh Familiya Ism Otasining ismi');
      const name = rawArgs.trim().replace(/\s+/g, ' ');
      const same = S.findPerson(c.state, name, t).filter((p) => S.normalizeName(c.state.people[p]) === S.normalizeName(name));
      if (same.length) throw new UserError(`${T.bold(c.state, same[0])} ro'yxatda bor.`);
      const from = removalDate(c, await store.getDay(t));
      const sim = structuredClone(c.state);
      const next = S.nextDateOf(sim, S.addPerson(sim, name, from), from);
      await store.setKV(`confirm:${c.actor}`, { type: 'add', name, from });
      return reply(msg, `Yangi xodim: <b>${T.esc(name)}</b>\nU joriy aylana oxirida, ${S.fmtDay(next)} da turadi.\n\nRo'yxatga qo'shilsinmi?`, {
        reply_markup: kb([[btn("✅ Ha, qo'shish", 'ad:x'), btn('Bekor', 'cx:x')]]),
      });
    }

    case 'bogla': {
      await requireAdmin(c);
      const target = msg.reply_to_message?.from;
      if (!target || target.is_bot) throw new UserError("Ulamoqchi bo'lgan odamning xabariga reply qilib yozing: /bogla Familiya");
      const pid = resolveOne(c, rawArgs);
      await store.linkUser(target.id, pid, [target.first_name, target.last_name].filter(Boolean).join(' '), msg.from.id);
      await log(c, 'bogla', `${c.state.people[pid]} ↔ ${target.first_name} (${target.id})`);
      return reply(msg, `Ulandi: ${T.bold(c.state, pid)} ↔ ${T.esc(target.first_name)}`);
    }

    default:
      return null;
  }
}

// ---------- private text input (pending steps) ----------

/** Someone joined the connected group → ask E'zoza whether they go on the duty list (nothing is added by itself). */
export async function handleGroupJoin(msg) {
  const state = await store.loadState();
  if (!state.groupId || state.groupId !== msg.chat.id) return;
  const today = S.todayISO();
  for (const u of msg.new_chat_members || []) {
    if (u.is_bot || (await store.pidOfUser(u.id)) != null) continue;
    const display = [u.first_name, u.last_name].filter(Boolean).join(' ');
    await store.setKV(`join:${u.id}`, { display, username: u.username || null });
    const who = `<b>${T.esc(display)}</b>${u.username ? ` (@${T.esc(u.username)})` : ''}`;
    // a full "Surname Name" that matches exactly one person on the list → probably already there
    const words = display.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).map((w) => S.normalizeName(w));
    const found = words.length >= 2 ? S.findPerson(state, display, today).filter((p) => {
      const [sur, first] = S.normalizeName(state.people[p]).split(' ');
      return words.includes(sur) && words.includes(first); // surname AND first name, in any order
    }) : [];
    const rows = found.length === 1
      ? [[btn(`🔗 Ha, bu ${short(state, found[0])}`, `lk:${u.id}:${found[0]}`)], [btn("➕ Yo'q, yangi odam — qo'shish", `nj:${u.id}`)], [btn('Kerak emas', 'cx:x')]]
      : [[btn("➕ Ha, ro'yxatga qo'shish", `nj:${u.id}`)], [btn("Yo'q, kerak emas", 'cx:x')]];
    await sendToApprover(`👤 Guruhga yangi a'zo qo'shildi: ${who}.\n` +
      (found.length === 1 ? `Ro'yxatda ${T.bold(state, found[0])} bor — shu odammi?` : "Navbatchilik ro'yxatiga qo'shaymi?"), kb(rows));
  }
}

async function askJoinName(c, uid, pressed) {
  await requireAdmin(c);
  const j = (await store.getKV(`join:${uid}`)) || { display: '' };
  await store.setKV(`pending:${c.actor}`, { type: 'joinname', uid, at: Date.now() });
  await editPressed(pressed, `To'liq familiya va ismini yozing, masalan: «Toshmatov Sardor Akmal o'g'li».` +
    (j.display ? `\nTelegram'dagi ismi: ${T.esc(j.display)}` : ''), kb([]));
}

async function linkJoined(c, uid, pid, pressed) {
  await requireAdmin(c);
  const j = (await store.getKV(`join:${uid}`)) || { display: '' };
  await store.linkUser(uid, pid, j.display, c.actor);
  await log(c, 'bogla', `${c.state.people[pid]} ↔ ${j.display} (${uid}) — guruhga qo'shilganda`);
  await editPressed(pressed, `Bog'landi: ${T.bold(c.state, pid)} ↔ ${T.esc(j.display)}. E'londa u belgilanadi (tag).`, kb([]));
  return "Bog'landi";
}

export async function handlePending(msg, pending) {
  const c = await context(msg.from.id);
  if (pending.type === 'joinname') {
    await store.delKV(`pending:${msg.from.id}`);
    await store.setKV(`joinlink:${c.actor}`, pending.uid);
    const name = (msg.text || '').trim();
    return handleCommand(msg, 'qosh', name.split(/\s+/), name);
  }
  if (pending.type === 'template') {
    const r = await setTemplate(c, msg, msg.text || ''); // on error the step stays open for a retry
    await store.delKV(`pending:${msg.from.id}`);
    return r;
  }
  if (pending.type === 'list') {
    await store.delKV(`pending:${msg.from.id}`);
    return proposeList(c, msg, L.namesFromText(msg.text || ''));
  }
  if (pending.type === 'place') {
    await requireAdmin(c);
    const found = S.findPerson(c.state, msg.text, pending.date);
    if (!found.length) return reply(msg, 'Topilmadi. Ism familiyasini qayta yozing (yoki /bekor).');
    await store.delKV(`pending:${msg.from.id}`);
    if (found.length === 1) return showPlaceMenu(c, pending.date, found[0], null, msg.chat.id);
    return reply(msg, 'Qaysi biri?', {
      reply_markup: kb(found.slice(0, 8).map((p) => [btn(c.state.people[p], `pk:${pending.date}:${p}`)])),
    });
  }
  return null;
}

// ---------- callbacks ----------

export async function handleCallback(cq) {
  const [kind, ...p] = String(cq.data || '').split(':');
  const msg = cq.message;

  const c = await context(cq.from.id);
  await requireAdmin(c);
  const date = p[0];
  switch (kind) {
    case 'ok': return { text: await approve(c, date, msg) };
    case 'tx': return { text: await approve(c, date, msg, true) };
    case 'dn': return { text: await approve(c, date, msg, false, true) };
    case 'bk': await refreshDM(c, date, msg); return {};
    case 'sw': await showSwapMenu(c, date, msg); return {};
    case 'sx': return { text: await swap(c, date, p[1], msg) };
    case 'sn':
      await store.setKV(`pending:${cq.from.id}`, { type: 'place', at: Date.now(), date });
      await api.sendMessage({ chat_id: cq.from.id, text: `${S.fmtDay(date)} uchun kimni qo'yamiz? Ism familiyasini yozing (masalan: Karimov Bilol).`, reply_markup: { force_reply: true } });
      return {};
    case 'pk': await showPlaceMenu(c, date, Number(p[1]), msg); return {};
    case 'sp': return { text: await placePerson(c, date, Number(p[1]), p[2], msg) };
    case 'nx': return { text: await setNone(c, date, p[1], null, msg) };
    // 'no'/'fr' only exist on older messages
    case 'no': case 'fm': case 'fr': await showCantCome(c, date, msg); return {};
    case 'fo': {
      const opt = p.at(-1); // older messages: fo:<date>:<reason>:<opt>
      if (opt === 'n') return { text: await nextPerson(c, date, msg) };
      if (opt === 'e') return { text: await setNone(c, date, 'd', null, msg) };
      return {};
    }
    case 'db': return { text: await debtorToday(c, date, Number(p[1]), msg) };
    case 'yd': return { text: await answerYesterday(c, date, p[1] === 'y', msg) };
    case 'st': return { text: await stoodInstead(c, date, Number(p[1]), msg) };
    case 'lv': await showLeft(c, date, Number(p[1]), msg); return {};
    case 'lx': return { text: await leftJob(c, date, Number(p[1]), p[2], msg) };
    case 'ad': return { text: await confirmAdd(c, msg) };
    case 'nj': await askJoinName(c, Number(p[0]), msg); return {};
    case 'lk': return { text: await linkJoined(c, Number(p[0]), Number(p[1]), msg) };
    case 'ab': return { text: await confirmAbsent(c, msg) };
    case 'nl': return { text: await confirmList(c, msg) };
    case 'cx': await store.delKV(`confirm:${c.actor}`); await editPressed(msg, 'Bekor qilindi.', kb([])); return {};
    case 'rm': return { text: await confirmRemove(c, Number(p[1]), p[0], msg) };
    case 'rmx': await editPressed(msg, 'Bekor qilindi.', kb([])); return {};
    default: return {};
  }
}

// ---------- new employee / new list (with confirmation) ----------

export async function confirmAdd(c, pressed) {
  await requireAdmin(c);
  const pr = await store.getKV(`confirm:${c.actor}`);
  if (!pr || pr.type !== 'add') throw new UserError('Bu so\'rov eskirgan — /qosh ni qayta yozing.');
  await store.delKV(`confirm:${c.actor}`);
  const from = pr.from < c.today ? c.today : pr.from;
  const pid = S.addPerson(c.state, pr.name, from);
  await save(c);
  await log(c, 'qosh', `${pr.name} ro'yxatga qo'shildi`);
  const uid = await store.getKV(`joinlink:${c.actor}`);
  if (uid) {
    await store.delKV(`joinlink:${c.actor}`);
    await store.linkUser(uid, pid, ((await store.getKV(`join:${uid}`)) || {}).display || pr.name, c.actor);
  }
  await editPressed(pressed, `Qo'shildi: ${T.bold(c.state, pid)}. Navbati: ${S.fmtDay(S.nextDateOf(c.state, pid, from))}.`, kb([]));
  return "Qo'shildi";
}

export async function confirmAbsent(c, pressed) {
  await requireAdmin(c);
  const pr = await store.getKV(`confirm:${c.actor}`);
  if (!pr || pr.type !== 'absent') throw new UserError("Bu so'rov eskirgan — qaytadan yozing.");
  await store.delKV(`confirm:${c.actor}`);
  const moved = S.absenceSwap(c.state, pr.pid, pr.from, pr.to);
  c.state.absences.push({ pid: pr.pid, from: pr.from, to: pr.to, reason: pr.reason });
  await log(c, 'yoq', `${c.state.people[pr.pid]}: ${S.fmtDate(pr.from)}–${S.fmtDate(pr.to)} ${T.REASONS[pr.reason] || ''}` + movedLog(c, moved));
  await afterChange(c, pr.from < c.today ? c.today : pr.from, { alsoRefresh: [c.today, S.addDays(c.today, 1), ...moved.map((m) => m.from)] });
  await editPressed(pressed, `Saqlandi: ${T.bold(c.state, pr.pid)}, ${S.fmtDate(pr.from)}–${S.fmtDate(pr.to)}.\n` + movedText(c, pr.pid, moved) +
    `\nKeyingi navbati: ${S.fmtDay(S.nextDateOf(c.state, pr.pid, c.today) || c.today)}.`, kb([]));
  return 'Saqlandi';
}

/** An .xlsx sent to the bot (any time, or after /royxat). */
export async function handleDocument(msg) {
  const c = await context(msg.from.id);
  await requireAdmin(c);
  const doc = msg.document;
  if (!/\.xlsx$/i.test(doc.file_name || '')) throw new UserError("Faqat Excel (.xlsx) fayl yoki matn ko'rinishidagi ro'yxat qabul qilinadi.");
  if (doc.file_size > 5e6) throw new UserError('Fayl juda katta.');
  await store.delKV(`pending:${msg.from.id}`);
  let names;
  try {
    names = L.namesFromXlsx(await downloadFile(doc.file_id), S.activeRoster(c.state, c.today).map((p) => c.state.people[p]));
  } catch (e) {
    console.error('xlsx', e);
    throw new UserError("Faylni o'qib bo'lmadi. Ro'yxatni matn qilib yuborsangiz ham bo'ladi: /royxat");
  }
  return proposeList(c, msg, names);
}

const listLines = (arr, f, max = 15) => arr.slice(0, max).map((x) => '• ' + f(x)).join('\n') + (arr.length > max ? `\n… yana ${arr.length - max} ta` : '');

async function proposeList(c, msg, names) {
  if (names.length < 3) throw new UserError("Ro'yxatda ism topilmadi. Har qatorda bitta F.I.Sh. bo'lsin.");
  const from = removalDate(c, await store.getDay(c.today));
  const active = S.activeRoster(c.state, from);
  const d = L.diffList(c.state, names, active);
  if (!d.added.length && !d.removed.length && !d.renamed.length && d.order.every((p, i) => p === active[i])) {
    return reply(msg, `Yangi ro'yxat (${names.length} kishi) hozirgisi bilan bir xil — o'zgartirish yo'q.`);
  }
  const lines = [`<b>Yangi ro'yxat: ${d.order.length} kishi</b> (hozir ${active.length})`];
  if (d.added.length) lines.push('', `➕ Qo'shiladi (${d.added.length}) — joriy aylana oxirida turishadi:`, listLines(d.added, T.esc));
  if (d.removed.length) lines.push('', `➖ Ro'yxatdan chiqadi (${d.removed.length}):`, listLines(d.removed, (p) => T.esc(c.state.people[p])));
  if (d.renamed.length) lines.push('', `✏️ Ismi yangilanadi (${d.renamed.length}):`, listLines(d.renamed, ([p, n]) => `${T.esc(c.state.people[p])} → ${T.esc(n)}`));
  if (d.dupes.length) lines.push('', `⚠️ Takrorlangan, e'tiborsiz qoldiriladi: ${d.dupes.map(T.esc).join(', ')}`);
  lines.push('', "Kim o'z navbatini o'tagan bo'lsa, o'tagan bo'lib qoladi. Navbat yangi ro'yxat tartibida davom etadi.");
  // preview the next days
  const sim = structuredClone(c.state);
  applyList(sim, d, from);
  lines.push('', '<b>Keyingi kunlar:</b>', [0, 1, 2, 3, 4].map((k) => { const day = S.addDays(from, k); const p = S.dutyOn(sim, day); return `${S.fmtDate(day)} — ${p == null ? '—' : T.esc(sim.people[p])}`; }).join('\n'));
  lines.push('', 'Tasdiqlaysizmi?');
  await store.setKV(`confirm:${c.actor}`, { type: 'list', names, from });
  return reply(msg, lines.join('\n'), { reply_markup: kb([[btn('✅ Tasdiqlash', 'nl:x'), btn('Bekor', 'cx:x')]]) });
}

function applyList(state, d, from) {
  S.freezeRound(state, from); // the current round keeps its days; the new order starts with the next round
  for (const [p, n] of d.renamed) state.people[p] = n;
  for (const p of d.removed) S.removePerson(state, p, from);
  const order = d.order.map((x) => (typeof x === 'number' ? x : S.addPerson(state, x.new, from)));
  // new order first; people who are no longer on the list keep their slot at the end (history only)
  state.order = [...order, ...state.order.filter((p) => !order.includes(p))];
}

export async function confirmList(c, pressed) {
  await requireAdmin(c);
  const pr = await store.getKV(`confirm:${c.actor}`);
  if (!pr || pr.type !== 'list') throw new UserError("Bu so'rov eskirgan — ro'yxatni qayta yuboring.");
  await store.delKV(`confirm:${c.actor}`);
  const from = removalDate(c, await store.getDay(c.today));
  const d = L.diffList(c.state, pr.names, S.activeRoster(c.state, from));
  applyList(c.state, d, from);
  await log(c, 'royxat', `Yangi ro'yxat: ${d.order.length} kishi (+${d.added.length}, -${d.removed.length}, ✏️${d.renamed.length})`);
  await afterChange(c, from, { alsoRefresh: [S.addDays(from, 1)] });
  await editPressed(pressed, `Ro'yxat yangilandi: ${d.order.length} kishi.\n${S.fmtDay(from)}: ${T.bold(c.state, S.dutyOn(c.state, from))}`, kb([]));
  return 'Yangilandi';
}

// ---------- group message template (/shablon) ----------

async function setTemplate(c, msg, text) {
  await requireAdmin(c);
  const t = text.trim();
  if (/^(standart|default|asl)$/i.test(t)) {
    if (c.state.templates) delete c.state.templates.morning;
  } else {
    if (!/\{ism\}/i.test(t)) throw new UserError("Shablonda {ism} bo'lishi kerak — navbatchining ismi shu joyga qo'yiladi.");
    if (t.length > 1500) throw new UserError('Shablon juda uzun (1500 belgigacha).');
    c.state.templates = { ...(c.state.templates || {}), morning: t };
  }
  await save(c);
  await log(c, 'shablon', 'Guruh xabari shabloni o\'zgartirildi');
  const pid = S.dutyOn(c.state, c.today) ?? 0;
  return reply(msg, "Saqlandi. Guruhda shunday chiqadi:\n\n" + T.groupMorning(c.state, c.links, pid, c.today));
}

// ---------- /yoq (remove from rotation) and /almashtir ----------

function removalDate(c, day) {
  return day.status === 'approved' ? S.addDays(c.today, 1) : c.today;
}

async function askRemove(c, msg, pid) {
  const from = S.dutyOn(c.state, c.today) === pid ? c.today : removalDate(c, await store.getDay(c.today));
  const next = S.nextDateOf(c.state, pid, from);
  let preview = '';
  if (next) {
    const sim = JSON.parse(JSON.stringify(c.state));
    S.removePerson(sim, pid, from);
    preview = `\n${S.fmtDay(next)} da uning o'rniga: ${T.bold(sim, S.dutyOn(sim, next))} (qolganlar ham bir kun oldinga suriladi).`;
  }
  return reply(msg, `${T.bold(c.state, pid)} navbatchilik ro'yxatidan chiqariladi.${preview}\n\nTasdiqlaysizmi?`, {
    reply_markup: kb([[btn('✅ Ha, chiqarish', `rm:${from}:${pid}`), btn('Bekor', 'rmx')]]),
  });
}

async function confirmRemove(c, pid, from, pressed) {
  await requireAdmin(c);
  if (!S.activeRoster(c.state, from).includes(pid)) throw new UserError("U allaqachon ro'yxatda yo'q.");
  if (from < c.today) from = S.dutyOn(c.state, c.today) === pid ? c.today : removalDate(c, await store.getDay(c.today));
  S.removePerson(c.state, pid, from);
  await log(c, 'chiqar', `${c.state.people[pid]} ${S.fmtDate(from)} dan ro'yxatdan chiqarildi`);
  await afterChange(c, from, { alsoRefresh: [S.addDays(from, 1)] });
  if (pressed) {
    await editPressed(pressed, `${T.bold(c.state, pid)} ro'yxatdan chiqarildi. ${S.fmtDay(from)}: ${T.bold(c.state, S.dutyOn(c.state, from))}.\n` +
      "Qaytarish kerak bo'lsa: /qosh F.I.Sh.", kb([]));
  }
  return 'Chiqarildi';
}

/** "Karimov Bilolni Fozilov Fazliddinga" (also "A bilan B", "A, B") → [pidA, pidB] */
function parseTwoNames(c, words) {
  const ws = words.filter((w) => !/^(bilan|va|↔|<->|-|—|,)$/i.test(w)).map((w) => w.replace(/,$/, ''));
  const variants = (part, suffix) => {
    const last = part[part.length - 1];
    const out = [part.join(' ')];
    const stripped = last.replace(suffix, '');
    if (stripped !== last && stripped.length >= 2) out.unshift([...part.slice(0, -1), stripped].join(' '));
    return out;
  };
  for (let i = 1; i < ws.length; i++) {
    for (const qa of variants(ws.slice(0, i), /(ni|ning)$/i)) {
      const a = S.findPerson(c.state, qa, c.today);
      if (a.length !== 1) continue;
      for (const qb of variants(ws.slice(i), /(ga|ka|qa|bilan)$/i)) {
        const b = S.findPerson(c.state, qb, c.today);
        if (b.length === 1 && b[0] !== a[0]) return [a[0], b[0]];
      }
    }
  }
  return null;
}

// ---------- Telegram "/" menu ----------

export async function setupCommands() {
  const cmds = [
    ['bugun', 'Bugungi navbatchi'], ['ertaga', 'Ertangi navbatchi'], ['hafta', 'Keyingi 7 kun'],
    ['yoq', "Ro'yxatdan chiqarish, o'rniga keyingisi"], ['almashtir', 'Ikki odamni almashtirish'],
    ['qosh', "Yangi xodim qo'shish"], ['royxat', "Yangi ro'yxat yuklash"], ['qoidalar', 'Bot amal qiladigan qoidalar'],
  ].map(([command, description]) => ({ command, description }));
  await quiet(api.deleteMyCommands({}));
  await quiet(api.deleteMyCommands({ scope: { type: 'all_chat_administrators' } }));
  for (const id of SUPER_ADMINS) await quiet(api.setMyCommands({ commands: cmds, scope: { type: 'chat', chat_id: id } }));
}

export async function setupGroupCommands(groupId) {
  const cmds = [['bugun', 'Bugungi navbatchi'], ['ertaga', 'Ertangi navbatchi'], ['hafta', 'Keyingi 7 kun']]
    .map(([command, description]) => ({ command, description }));
  for (const id of SUPER_ADMINS) await quiet(api.setMyCommands({ commands: cmds, scope: { type: 'chat_member', chat_id: groupId, user_id: id } }));
}

// ---------- ticks entry ----------

export async function handleTick(msg) {
  if (!TICK_SENDERS.includes(msg.from?.id)) return false;
  const text = msg.text || '';
  let m = /^#tick (\d{4}-\d{2}-\d{2}) ([me])\b/.exec(text);
  if (m) {
    const c = await context(msg.from.id);
    if (m[2] === 'm') await morningTick(c, m[1]);
    else await eveningTick(c, m[1]);
    return true;
  }
  m = /^#ticks_until (\d{4}-\d{2}-\d{2})/.exec(text);
  if (m) {
    const c = await context(msg.from.id);
    c.state.ticksUntil = m[1];
    c.state.refillWarnedOn = null;
    await save(c);
    return true;
  }
  return false;
}

export { TICK_SENDERS };

/** Helpers for the free-text chat layer (lib/chat.js). */
export const internals = {
  HTML, btn, kb, short, reply, requireAdmin, removalDate, askRemove, showPlaceMenu, showCantCome, sendToApprover, stoodChange, movedText,
  afterChange, editPressed, save, log, refreshDM,
};
