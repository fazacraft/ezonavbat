// Message texts (HTML parse mode). Pure — no sdk imports.

import { TASKS } from './roster.js';
import { fmtDate, fmtDay, dutyOn, absenceOf, addDays, weekday } from './schedule.js';

/** HTML message → plain text (for the clipboard). */
export function plain(html) {
  return String(html).replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export const REASONS = { k: 'kasal', t: 'komandirovkada', s: "ta'tilda", b: 'boshqa sabab' };

export function reasonCode(text) {
  const t = String(text || '').toLowerCase();
  if (/komand|safar|командир/.test(t)) return 't';
  if (/ta.?til|отпуск/.test(t)) return 's';
  if (/kasal|bolnis|бол|tob|isitma/.test(t) || !t.trim()) return 'k';
  return 'b';
}

export function nameOf(state, pid) {
  return pid == null ? null : state.people[pid];
}

/** Clickable mention when the person is linked, bold name otherwise. */
export function tag(state, links, pid) {
  if (pid == null) return '—';
  const name = esc(state.people[pid]);
  const uid = links.get(pid);
  return uid ? `<a href="tg://user?id=${uid}">${name}</a>` : `<b>${name}</b>`;
}

export function bold(state, pid) {
  return pid == null ? "<i>navbatchi yo'q</i>" : `<b>${esc(state.people[pid])}</b>`;
}

// ---------- group ----------
// Group texts never say why someone can't make it — that stays between them and E'zoza.

export const DEFAULT_MORNING = 'Assalomu alaykum!\n\nBugungi navbatchimiz — {ism}. Oldindan rahmat!\n\nVazifalar: /vazifalar';

/** E'zoza's own template (state.templates.morning) or the default. {ism} {sana} {kun} */
export function renderTemplate(template, state, links, pid, date) {
  return esc(template)
    .replace(/\{ism\}/gi, tag(state, links, pid))
    .replace(/\{sana\}/gi, fmtDate(date))
    .replace(/\{kun\}/gi, weekday(date));
}

export function groupMorning(state, links, pid, date) {
  return renderTemplate(state.templates?.morning || DEFAULT_MORNING, state, links, pid, date);
}

export function groupReplacement(state, links, newPid) {
  return `Bugungi navbatchi o'zgardi: ${tag(state, links, newPid)}. Yordamingiz uchun rahmat!`;
}

export function groupNone() {
  return "Bugun navbatchilik bo'lmaydi.";
}

export function tasksText() {
  return '<b>Navbatchining vazifalari</b>\n\n' + TASKS.map((t, i) => `${i + 1}. ${esc(t)}.`).join('\n');
}

// ---------- approver DM ----------

export function dmHeading(date, today) {
  if (date === today) return `Bugun, ${fmtDay(date)}`;
  if (date === addDays(today, 1)) return `Ertaga, ${fmtDay(date)}`;
  return fmtDay(date);
}

export function dmMain(state, links, date, today, day) {
  const pid = dutyOn(state, date);
  const lines = [`<b>${dmHeading(date, today)}</b>`];
  if (day.status === 'approved') {
    lines.push(`Navbatchi: ${bold(state, pid)} — ${day.groupMsg ? 'guruhga yuborildi' : 'yuborildi'} ✅`);
    return lines.join('\n');
  }
  if (day.status === 'none' || pid == null) {
    lines.push("Navbatchi yo'q.");
    return lines.join('\n');
  }
  lines.push(`Navbatchi: ${bold(state, pid)}`);
  const abs = absenceOf(state, pid, date);
  if (abs) lines.push(`Diqqat: ${esc(REASONS[abs.reason] || abs.reason)}, ${fmtDate(abs.from)}–${fmtDate(abs.to)}.`);
  if (date === today) lines.push('', state.groupId ? 'Guruhga yuboraymi?' : "📋 bosilsa, guruh uchun matn nusxalanadi — guruhga qo'yib yuborasiz.");
  return lines.join('\n');
}
