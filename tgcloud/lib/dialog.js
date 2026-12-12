// The conversation with E'zoza when something needs thinking (lib/agent.js does the thinking):
// the model asks a question with options, or proposes actions; the engine shows exactly what would
// change; nothing is saved until she presses ✅. What she says as a general rule is kept in `rules`
// and given to the model every time, so next time it doesn't ask.
//
// kv `dialog:<user>` = { at, turns: [{ role, content }], options?, plan?: { actions, rule, text }, rule? }
// kv `rules`         = [{ id, text, at, by }]

import { api } from 'sdk';
import * as A from './agent.js';
import * as AI from './ai.js';
import * as S from './schedule.js';
import * as T from './texts.js';
import * as store from './store.js';
import { context, internals as B, UserError } from './bot.js';

const DIALOG_TTL_MS = 30 * 60 * 1000;

// ---------- storage ----------

export async function getDialog(actor) {
  const d = await store.getKV(`dialog:${actor}`);
  if (!d || !(Date.now() - (d.at || 0) < DIALOG_TTL_MS)) return null;
  return d;
}

const saveDialog = (actor, d) => store.setKV(`dialog:${actor}`, { ...d, at: Date.now() });
export const endDialog = (actor) => store.delKV(`dialog:${actor}`);

export async function getRules() {
  const r = await store.getKV('rules');
  return Array.isArray(r) ? r : A.SEED_RULES;
}

async function addRule(text, by) {
  const rules = await getRules();
  if (rules.some((r) => r.text === text)) return rules;
  const id = rules.reduce((m, r) => Math.max(m, r.id), 0) + 1;
  const next = [...rules, { id, text, at: S.todayISO(), by }];
  await store.setKV('rules', next);
  return next;
}

/** Past days' status (announced or not) for the facts the model sees. */
async function recentDays(today) {
  const out = {};
  for (let k = 1; k <= 14; k++) {
    const d = S.addDays(today, -k);
    out[d] = { status: (await store.getDay(d)).status };
  }
  return out;
}

// ---------- one turn ----------

const esc = T.esc;
const label = (opt, i) => {
  const head = opt.split(' — ')[0];
  return `${i + 1}. ${head.length > 40 ? head.slice(0, 38) + '…' : head}`;
};

function changeLines(before, after, changes, today) {
  const n = (st, p) => (p == null ? "hech kim" : esc(A.shortName(st, p)));
  const lines = changes.slice(0, 8).map((x) => `• ${S.fmtDay(x.date)}${x.date === today ? ' — bugun' : ''}: ${n(before, x.before)} → <b>${n(after, x.after)}</b>`);
  if (changes.length > 8) lines.push(`… yana ${changes.length - 8} kun`);
  return lines.join('\n');
}

/**
 * Her message → the model → a question / a plan to confirm / an answer.
 * Returns false when the agent can't be used (model down, nonsense) — the caller falls back.
 */
export async function agentReply(c, msg, text) {
  const dlg = (await getDialog(c.actor)) || { turns: [] };
  const rules = await getRules();
  const days = await recentDays(c.today);
  const people = A.mentioned(c.state, [...dlg.turns.filter((t) => t.role === 'user').map((t) => t.content), text], c.today);
  const system = A.system(c.state, c.today, { days, people, rules });
  let raw;
  let o;
  try {
    raw = await AI.agentTurn(A.messages(system, dlg.turns, text));
    o = A.validate(raw, c.today);
  } catch (e) {
    console.error('agent', e.message);
    return false;
  }
  await store.logHistory(c.actor, 'agent', `${text.slice(0, 200)} → ${A.render(raw)}`.slice(0, 1200));
  const turns = [...dlg.turns, { role: 'user', content: text }, { role: 'assistant', content: A.render(raw) }].slice(-6);
  const chat = msg.chat.id;

  if (o.mode === 'ask') {
    await saveDialog(c.actor, { turns, options: o.options, question: o.text });
    const body = `${esc(o.text)}\n\n${o.options.map((x, i) => `${i + 1}. ${esc(x)}`).join('\n')}\n\n<i>Tugmani bosing yoki o'zingiz yozing.</i>`;
    await api.sendMessage({ chat_id: chat, text: body, ...B.HTML,
      reply_markup: B.kb([...o.options.map((x, i) => [B.btn(label(x, i), `ao:${i}`)]), [B.btn('Bekor', 'ax:x')]]) });
    return true;
  }

  if (o.mode === 'plan') {
    const { steps, errors } = A.resolveActions(c.state, c.today, o.actions);
    if (errors.length) {
      await saveDialog(c.actor, { turns });
      await B.reply(msg, `${esc(o.text)}\n\nLekin buni bajara olmayman: ${esc(errors.join('; '))}. Aniqroq yozib bera olasizmi?`);
      return true;
    }
    const after = structuredClone(c.state);
    A.applySteps(after, c.today, steps);
    const changes = A.diff(c.state, after, c.today);
    if (!changes.length && !steps.some((s) => ['absent', 'remove', 'add'].includes(s.op))) {
      await saveDialog(c.actor, { turns });
      await B.reply(msg, `${esc(o.text)}\n\nJadvalda o'zgarish yo'q — allaqachon shunday 🙂`);
      return true;
    }
    await saveDialog(c.actor, { turns, plan: { actions: o.actions, rule: o.rule, text: o.text } });
    const t = S.dutyOn(after, c.today);
    let body = `${esc(o.text)}\n\n${changes.length ? `O'zgaradi:\n${changeLines(c.state, after, changes, c.today)}` : ''}`;
    body += `\n\nBugun: ${t == null ? "navbatchi yo'q" : T.bold(after, t)}. Boshqa kunlar o'zgarmaydi.`;
    if (o.rule) body += `\n\nQoida sifatida ham eslab qolishim mumkin: «${esc(o.rule)}»`;
    const rows = [[B.btn('✅ Tasdiqlash', 'ap:a'), B.btn('Bekor', 'ax:x')]];
    if (o.rule) rows.unshift([B.btn('✅ Tasdiqlash + qoidani eslab qolish', 'ap:r')]);
    await api.sendMessage({ chat_id: chat, text: body, ...B.HTML, reply_markup: B.kb(rows) });
    return true;
  }

  // answer
  if (o.rule) {
    await saveDialog(c.actor, { turns, rule: o.rule });
    await api.sendMessage({ chat_id: chat, text: `${esc(o.text)}\n\nQoida: «${esc(o.rule)}»\nEslab qolaymi?`, ...B.HTML,
      reply_markup: B.kb([[B.btn('📌 Ha, eslab qol', 'rs:s'), B.btn("Yo'q", 'ax:x')]]) });
    return true;
  }
  await saveDialog(c.actor, { turns });
  await B.reply(msg, esc(o.text || 'Tushundim.'));
  return true;
}

// ---------- buttons ----------

async function applyPlan(c, withRule, pressed) {
  const dlg = await getDialog(c.actor);
  if (!dlg?.plan) throw new UserError('Bu taklif eskirgan — qaytadan yozing.');
  const { steps, errors } = A.resolveActions(c.state, c.today, dlg.plan.actions);
  if (errors.length) throw new UserError(`Bajarib bo'lmadi: ${errors.join('; ')}`);
  const before = structuredClone(c.state);
  A.applySteps(c.state, c.today, steps);
  const changes = A.diff(before, c.state, c.today);
  // past days she corrected: they are history now (announced = stood)
  for (const x of changes) {
    if (x.date >= c.today) continue;
    c.state.overrides[x.date] = x.after;
    await store.patchDay(x.date, x.after == null ? { status: 'none', pid: null } : { status: 'approved', pid: x.after });
  }
  const summary = changes.map((x) => `${S.fmtDate(x.date)}: ${T.nameOf(c.state, x.after) || "hech kim"}`).join(', ');
  await B.log(c, 'agent_apply', `${dlg.plan.text}${summary ? ` [${summary}]` : ''}`.slice(0, 900));
  let ruleNote = '';
  if (withRule && dlg.plan.rule) {
    await addRule(dlg.plan.rule, c.actor);
    ruleNote = `\n📌 Qoida eslab qolindi: «${esc(dlg.plan.rule)}»`;
  }
  await endDialog(c.actor);
  await B.afterChange(c, c.today, { alsoRefresh: [S.addDays(c.today, 1)] });
  const t = S.dutyOn(c.state, c.today);
  await B.editPressed(pressed, `✅ Saqlandi. ${esc(dlg.plan.text)}${ruleNote}\n\nBugun: ${t == null ? "navbatchi yo'q" : T.bold(c.state, t)}.`, B.kb([]));
  return 'Saqlandi';
}

export async function handleDialogCallback(cq) {
  const [kind, arg] = String(cq.data || '').split(':');
  const c = await context(cq.from.id);
  await B.requireAdmin(c);
  const pressed = cq.message;
  switch (kind) {
    case 'ao': { // an option = her answer
      const dlg = await getDialog(c.actor);
      const opt = dlg?.options?.[Number(arg)];
      if (!opt) throw new UserError('Bu savol eskirgan — qaytadan yozing.');
      await B.editPressed(pressed, `${esc(dlg.question || '')}\n\n→ <i>${esc(opt)}</i>`, B.kb([]));
      api.sendChatAction({ chat_id: pressed.chat.id, action: 'typing' }).catch(() => {});
      if (!(await agentReply(c, pressed, opt))) await B.reply(pressed, "Hozir o'ylaydigan qismim ishlamayapti 😔 Buyruqlar va tugmalar ishlaydi: /help");
      return {};
    }
    case 'ap': return { text: await applyPlan(c, arg === 'r', pressed) };
    case 'rs': {
      const dlg = await getDialog(c.actor);
      if (!dlg?.rule) throw new UserError('Bu taklif eskirgan.');
      await addRule(dlg.rule, c.actor);
      await endDialog(c.actor);
      await B.editPressed(pressed, `📌 Eslab qolindi: «${esc(dlg.rule)}»\n\nBarcha qoidalar: /qoidalar`, B.kb([]));
      return { text: 'Saqlandi' };
    }
    case 'ax':
      await endDialog(c.actor);
      await B.editPressed(pressed, 'Bekor qilindi — hech narsa o\'zgarmadi.', B.kb([]));
      return {};
    case 'rd': {
      const rules = (await getRules()).filter((r) => r.id !== Number(arg));
      await store.setKV('rules', rules);
      await showRules(c, pressed, true);
      return { text: "O'chirildi" };
    }
    default: return {};
  }
}

export const DIALOG_CALLBACKS = new Set(['ao', 'ap', 'rs', 'ax', 'rd']);

/** /qoidalar — E'zoza's rules the model follows, each can be deleted. */
export async function showRules(c, msg, edit = false) {
  const rules = await getRules();
  const text = rules.length
    ? `<b>Qoidalar</b> (bot shularga qarab ish qiladi):\n${rules.map((r, i) => `${i + 1}. ${esc(r.text)}`).join('\n')}\n\nYangi qoida qo'shish uchun shunchaki yozing, masalan: «bundan keyin kim kasal bo'lsa, ertangi odam bilan almashadi».`
    : "Hozircha qoida yo'q. Yozing, masalan: «bundan keyin kim kasal bo'lsa, ertangi odam bilan almashadi».";
  const reply_markup = B.kb(rules.map((r, i) => [B.btn(`🗑 ${i + 1}-qoidani o'chirish`, `rd:${r.id}`)]));
  if (edit) return B.editPressed(msg, text, reply_markup);
  return api.sendMessage({ chat_id: msg.chat.id, text, ...B.HTML, reply_markup });
}
