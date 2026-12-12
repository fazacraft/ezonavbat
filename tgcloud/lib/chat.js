// Free-text chat with E'zoza: the local model only understands the message (lib/ai.js);
// this file decides what to show, and every change still goes through a confirmation button.
// The bot's own words come from hand-written phrases (the model's Uzbek is not good enough yet).

import { api } from 'sdk';
import * as AI from './ai.js';
import * as S from './schedule.js';
import * as T from './texts.js';
import * as store from './store.js';
import { context, handleCommand, internals as B, UserError } from './bot.js';
import * as D from './dialog.js';
import { mentioned } from './agent.js';

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ---------- phrases (sizlab, warm, a little playful) ----------

export const TALK = {
  greeting: [
    "Va alaykum assalom, E'zoza! Navbatchilar safda, buyruqni kutyapman 🙂",
    "Va alaykum assalom! Bugun ham navbatchilikni birga eplaymiz.",
    "Assalomu alaykum, E'zoza! Ro'yxat joyida, men ham joyimda.",
  ],
  thanks: [
    "Arzimaydi, E'zoza! Sizga yordam berish — mening navbatchiligim 🙂",
    "Sog' bo'ling! Yana kerak bo'lsam, shu yerdaman.",
    "Arzimaydi! Siz bo'lmasangiz, bu ro'yxat ham tartibsiz bo'lardi.",
  ],
  how_are_you: [
    "Rahmat, yaxshi! Men charchamayman — navbatchilik menga yoqadi 🙂 O'zingiz qalaysiz?",
    "Zo'r, rahmat! Botlar charchamaydi, faqat ba'zan internet charchaydi.",
    "Yaxshi, rahmat so'raganingiz uchun! Bugungi navbatchi ham joyida, demak hammasi yaxshi.",
  ],
  bad_mood: [
    "Ey, kayfiyatni tushirmang, E'zoza! Hech bo'lmasa bugungi navbatchilikni men o'z zimmamga olaman — ro'yxat bo'yicha 🙂",
    "Bunday kunlar ham bo'ladi. Bir piyola choy iching, navbatchilarni menga qo'yib bering.",
    "Tushunaman. Hech narsa qilmasangiz ham bo'ladi — ertalab sizga o'zim eslatib turaman.",
  ],
  joke: [
    "Navbatchi kecha shunchalik yaxshi tozaladiki, ertalab ofisga kirgan direktor «Biz ko'chib ketdikmi?» deb so'rabdi 😄",
    "Bilasizmi, nega men hech qachon kasal bo'lmayman? Chunki ro'yxatda o'zimni yozmaganman 😄",
    "Navbatchilik — bu shunday sport: hamma qatnashadi, lekin hech kim medal so'ramaydi 😄",
  ],
  praise: [
    "Rahmat, E'zoza! Lekin asosiy ishni baribir siz qilasiz, men faqat eslatib turaman 🙂",
    "Iltifotingiz uchun rahmat! Shunday maqtovdan keyin ertaga ham vaqtida eslatishga majburman 🙂",
  ],
  bye: [
    "Xayr, E'zoza! Ertalab bugungi navbatchi bilan o'zim kelaman 🙂",
    "Ko'rishguncha! Ro'yxat menda, xotirjam bo'ling.",
  ],
  other: [
    "Gapingiz yoqdi 🙂 Navbatchilik bo'yicha biror narsa kerak bo'lsa, bemalol yozing.",
  ],
};

const UNKNOWN = [
  "Afsuski, bu borada yordam berolmayman — men faqat navbatchilik ro'yxatini yuritaman. Masalan, «ertaga kim navbatchi?» deb so'rang 🙂",
  "Bu masalada men ojizman 🙂 Lekin navbatchilik bo'yicha so'rasangiz — darhol javob beraman.",
];

const CLARIFY = [
  "Kimni nazarda tutyapsiz? Ism-familiyasini yozib bering, masalan: «Karimov Bilol ertaga turolmaydi».",
  "Biroz aniqroq yozib bera olasizmi? Kim va qaysi kun — shu ikkisini bilsam, darhol taklif qilaman.",
];

const NOT_UNDERSTOOD = "Kechirasiz, tushunmadim 🤔 Boshqacharoq yozib ko'ring yoki tugmalardan foydalaning: /help";
const AI_DOWN = "Hozir gapni tushunadigan qismim ishlamayapti 😔 Buyruqlar va tugmalar ishlaydi: /help";

// ---------- helpers ----------

function say(msg, text, extra) {
  return B.reply(msg, text, extra);
}

/** Name from the model → exactly one pid, or a message to E'zoza (and null). */
async function resolve(c, msg, name, date) {
  if (!name) {
    await say(msg, pick(CLARIFY));
    return null;
  }
  let found = S.findPerson(c.state, name, date || c.today);
  if (!found.length && msg.text) {
    // the model sometimes garbles a name ("Ramazon" → "Ramon"): look for it in her own words instead
    const words = msg.text.split(/[\s,.!?;:()]+/).map((w) => w.replace(/(ning|ni|ga|dan|da|lar)$/i, '')).filter((w) => w.length >= 3);
    const hits = [...new Set(words.flatMap((w) => S.findPerson(c.state, w, date || c.today)))];
    if (hits.length === 1) found = hits;
  }
  if (found.length === 1) return found[0];
  if (!found.length) {
    await say(msg, `«${T.esc(name)}» ro'yxatda topilmadi 🤔 Familiyasini tekshirib, qaytadan yozing.`);
    return null;
  }
  await say(msg, `«${T.esc(name)}» bo'yicha bir nechta odam bor — to'liqroq yozing:\n` +
    found.slice(0, 8).map((p) => '• ' + T.esc(c.state.people[p])).join('\n'));
  return null;
}

function futureDate(c, d) {
  const date = d || c.today;
  if (date < c.today) throw new UserError("O'tgan kunni o'zgartirib bo'lmaydi.");
  return date;
}

const OK = ['Tushundim 👌', "Xo'p, E'zoza!", 'Mana, tayyorladim:', 'Bajonidil!'];

// Changes whose effect on other people may need a question → the agent (lib/dialog.js) when it is on.
const AGENT_INTENTS = new Set(['stood', 'assign', 'cant_come', 'swap', 'absent', 'left_job', 'add_employee', 'no_duty', 'clarify']);
// She states a general rule ("bundan keyin…", "doim…") — the parser has no intent for it.
const RULE_WORDS = /bundan keyin|bundan buyon|har doim|\bdoim\b|qoida|eslab qol|hamma o.?z(i(ni)?)? kunida|surilmas|surilmaydi/i;
const THANKS = /^(rahmat|raxmat|спасибо|ok+|xo.?p|bo.?ldi|tushunarli)\b/i;

// ---------- simple questions: straight from the table, no model ----------
// Fast, and works when the model can't (the GPU busy with training, Ollama down).

const DAY_WORDS = [[/(^|[^a-zа-я])(bugun|bugungi|бугун|сегодня)/i, 0], [/(^|[^a-zа-я])(ertaga|ertangi|эртага|завтра)/i, 1],
  [/(^|[^a-zа-я])(indinga|ertadan keyin|индинга|послезавтра)/i, 2], [/(^|[^a-zа-я])(kecha|kechagi|кеча|вчера)/i, -1]];
const CHANGE_WORDS = /kasal|qo.?y|almash|o.?rniga|kelolma|kela olma|turolma|tura olma|ketdi|qo.?sh|chiqar|bo.?sh|касал|алмаш/i;

export async function quickAnswer(c, text) {
  const t = text.toLowerCase();
  if (CHANGE_WORDS.test(t)) return null;
  const who = mentioned(c.state, [text], c.today);
  if (/qachon|қачон|когда/.test(t) && who.length === 1) {
    const pid = who[0];
    let last = null;
    for (let k = 1; k <= 60 && !last; k++) { const d = S.addDays(c.today, -k); if (S.dutyOn(c.state, d) === pid) last = d; }
    const next = S.nextDateOf(c.state, pid, c.today);
    const parts = [];
    if (last) parts.push(`oxirgi marta ${S.fmtDay(last)} turgan${(await store.getDay(last)).status === 'approved' ? " (e'lon qilingan)" : ''}`);
    parts.push(next ? `${next === c.today ? 'bugun turadi' : `keyingi navbati — ${S.fmtDay(next)}`}` : "yaqin navbati yo'q");
    return `${T.bold(c.state, pid)}: ${parts.join('; ')}.`;
  }
  if (!/(^|[^a-zа-я])(kim|ким|кто)([^a-zа-я]|$)/i.test(t) || who.length) return null;
  const hit = DAY_WORDS.find(([re]) => re.test(t));
  if (!hit) return null;
  const d = S.addDays(c.today, hit[1]);
  const p = S.dutyOn(c.state, d);
  if (d < c.today) return `Kecha, ${S.fmtDay(d)} navbatchi ${p == null ? "bo'lmagan" : `— ${T.bold(c.state, p)}`}.`;
  const day = await store.getDay(d);
  const when = T.dmHeading(d, c.today);
  return p == null ? `${when}: navbatchi yo'q.` : `${when} navbatchi — ${T.bold(c.state, p)}${day.status === 'approved' ? " (e'lon qilingan)" : ''}.`;
}

// ---------- entry point ----------

export async function handleFreeText(msg) {
  const c = await context(msg.from.id);
  await B.requireAdmin(c);
  const text = (msg.text || '').trim();
  if (!text) return;
  api.sendChatAction({ chat_id: msg.chat.id, action: 'typing' }).catch(() => {});

  if (AI.agentEnabled()) {
    // a conversation is open: her message is an answer to the bot's question / plan
    if (await D.getDialog(c.actor)) {
      if (THANKS.test(text)) { await D.endDialog(c.actor); return say(msg, pick(TALK.thanks)); }
      if (await D.agentReply(c, msg, text)) return null;
    } else if (RULE_WORDS.test(text) && (await D.agentReply(c, msg, text))) return null;
  }

  const quick = await quickAnswer(c, text);
  if (quick) return say(msg, quick);

  const tomorrow = S.addDays(c.today, 1);
  const name = (d) => { const p = S.dutyOn(c.state, d); return p == null ? null : c.state.people[p]; };
  let o;
  try {
    o = await AI.understand(text, c.today, { todayDuty: name(c.today), tomorrowDuty: name(tomorrow) }, { timeoutMs: 45000 });
  } catch (e) {
    console.error('ai', e.message);
    return say(msg, AI_DOWN);
  }
  await store.logHistory(c.actor, 'ai', `${text.slice(0, 200)} → ${JSON.stringify(o)}`);
  if (AI.agentEnabled() && AGENT_INTENTS.has(o.intent) && (await D.agentReply(c, msg, text))) return null;

  switch (o.intent) {
    case 'who': {
      const d = o.date || c.today;
      const p = S.dutyOn(c.state, d);
      const when = T.dmHeading(d, c.today);
      if (p == null) return say(msg, `${when}: navbatchi yo'q.`);
      const day = await store.getDay(d);
      return say(msg, `${when} navbatchi — ${T.bold(c.state, p)}${day.status === 'approved' ? " (e'lon qilingan)" : ''}.`);
    }

    case 'week':
      return handleCommand(msg, 'hafta', [], '');

    case 'assign': {
      const date = futureDate(c, o.date);
      const pid = await resolve(c, msg, o.person, date);
      if (pid == null) return null;
      if (S.dutyOn(c.state, date) === pid) return say(msg, `${T.bold(c.state, pid)} ${T.dmHeading(date, c.today).toLowerCase()} allaqachon navbatchi 🙂`);
      await say(msg, pick(OK));
      return B.showPlaceMenu(c, date, pid, null, msg.chat.id);
    }

    case 'swap': {
      const a = await resolve(c, msg, o.person);
      if (a == null) return null;
      const b = await resolve(c, msg, o.other_person);
      if (b == null) return null;
      if (a === b) return say(msg, 'Ikkalasi bitta odam-ku 🙂 Ikki xil odamni yozing.');
      const da = S.nextDateOf(c.state, a, c.today);
      const db = S.nextDateOf(c.state, b, c.today);
      if (!da || !db) return say(msg, `${T.bold(c.state, da ? b : a)}ning navbati topilmadi.`);
      return say(msg, `${pick(OK)}\n\n${T.bold(c.state, a)} — ${S.fmtDay(da)}\n${T.bold(c.state, b)} — ${S.fmtDay(db)}\n\nKunlarini almashtiraymi?`, {
        reply_markup: B.kb([[B.btn('✅ Ha, almashtir', `sx:${da}:${db}`), B.btn('Bekor', 'cx:x')]]),
      });
    }

    case 'cant_come': {
      const date = futureDate(c, o.date);
      const duty = S.dutyOn(c.state, date);
      if (duty == null) return say(msg, `${T.dmHeading(date, c.today)} navbatchi yo'q.`);
      if (o.person) {
        const pid = await resolve(c, msg, o.person, date);
        if (pid == null) return null;
        if (pid !== duty) {
          const own = S.nextDateOf(c.state, pid, c.today);
          return say(msg, `${T.bold(c.state, pid)} ${T.dmHeading(date, c.today).toLowerCase()} navbatchi emas (navbatchi — ${T.bold(c.state, duty)}).` +
            (own ? `\nUning navbati: ${S.fmtDay(own)}. Kerak bo'lsa, «${T.esc(B.short(c.state, pid))} ${S.fmtDate(own)} da turolmaydi» deb yozing.` : ''));
        }
      }
      return B.showCantCome(c, date, null);
    }

    case 'absent': {
      const pid = await resolve(c, msg, o.person, o.date);
      if (pid == null) return null;
      const from = o.date && o.date >= c.today ? o.date : c.today;
      if (!o.end_date) return say(msg, `${T.bold(c.state, pid)} qaysi sanagacha bo'lmaydi? Masalan: «${T.esc(B.short(c.state, pid))} ${S.fmtDate(from)}-dan 20.12-gacha ta'tilda».`);
      if (o.end_date < from) return say(msg, 'Tugash sanasi boshlanishidan oldin chiqib qoldi 🤔 Sanalarni tekshirib yozing.');
      const reason = { sick: 'k', trip: 't', vacation: 's' }[o.reason] || 'b';
      await store.setKV(`confirm:${c.actor}`, { type: 'absent', pid, from, to: o.end_date, reason });
      const sim = structuredClone(c.state);
      const moved = S.absenceSwap(sim, pid, from, o.end_date);
      return say(msg, `${pick(OK)}\n\n${T.bold(c.state, pid)} ${S.fmtDate(from)}–${S.fmtDate(o.end_date)} bo'lmaydi` +
        (reason !== 'b' ? ` (${T.REASONS[reason]})` : '') + `.\n${B.movedText(c, pid, moved)}\n\nSaqlaymi?`, {
        reply_markup: B.kb([[B.btn('✅ Saqlash', 'ab:x'), B.btn('Bekor', 'cx:x')]]),
      });
    }

    case 'left_job': {
      const pid = await resolve(c, msg, o.person);
      if (pid == null) return null;
      return B.askRemove(c, msg, pid);
    }

    case 'add_employee': {
      if (!o.person || o.person.split(/\s+/).length < 2) return say(msg, "Yangi xodimning familiyasi va ismini to'liq yozing, masalan: «Yangi xodim: Toshmatov Sardor».");
      return handleCommand(msg, 'qosh', o.person.split(/\s+/), o.person);
    }

    case 'no_duty': {
      const date = futureDate(c, o.date);
      if (S.dutyOn(c.state, date) == null) return say(msg, `${T.dmHeading(date, c.today)} navbatchi allaqachon yo'q.`);
      return say(msg, `${T.dmHeading(date, c.today)} navbatchi bo'lmaydi, qolganlar bir kunga suriladi. Tasdiqlaysizmi?`, {
        reply_markup: B.kb([[B.btn('✅ Ha', `nx:${date}:s`), B.btn('Bekor', 'cx:x')]]),
      });
    }

    case 'posted': {
      const day = await store.getDay(c.today);
      const p = S.dutyOn(c.state, c.today);
      if (p == null) return say(msg, "Bugun navbatchi yo'q edi-ku 🙂");
      if (day.status === 'approved') return say(msg, "Rahmat! Bugungi e'lon allaqachon belgilangan ✅");
      return say(msg, `Rahmat, E'zoza! Bugun ${T.bold(c.state, p)} e'lon qilindi deb belgilaymi?`, {
        reply_markup: B.kb([[B.btn('✅ Ha', `dn:${c.today}`), B.btn("Yo'q", 'cx:x')]]),
      });
    }

    case 'stood': {
      // a past day: who actually did the duty (the bot does not see the group, so E'zoza corrects it)
      const d = o.date || S.addDays(c.today, -1);
      if (!o.person && d < c.today) { // "kecha kim navbatchi edi?"
        const p = S.dutyOn(c.state, d);
        return say(msg, `${S.fmtDay(d)} jadval bo'yicha navbatchi — ${p == null ? "yo'q" : T.bold(c.state, p)}.`);
      }
      if (d >= c.today) {
        return say(msg, `${T.dmHeading(d, c.today)} hali o'tmagan 🙂 Shu kunga qo'ymoqchi bo'lsangiz: «${T.dmHeading(d, c.today).split(',')[0].toLowerCase()} ${T.esc(o.person || 'Familiya')}ni qo'ying».`);
      }
      const pid = await resolve(c, msg, o.person, d);
      if (pid == null) return null;
      const day = await store.getDay(d);
      const { plan, st } = await B.stoodChange(c, d, pid);
      if (plan.kind === 'same') {
        if (day.status === 'approved') return say(msg, `Ha, ${S.fmtDay(d)} navbatchi ${T.bold(c.state, pid)} edi ✅`);
        return say(msg, `Ha, ${S.fmtDay(d)} navbatchi ${T.bold(c.state, pid)} edi. «Turdi» deb belgilaymi?`, {
          reply_markup: B.kb([[B.btn('✅ Ha, turdi', `yd:${d}:y`), B.btn('Bekor', 'cx:x')]]),
        });
      }
      const was = S.dutyOn(c.state, d);
      let text = `${S.fmtDay(d)} jadval bo'yicha ${was == null ? "navbatchi yo'q" : T.bold(c.state, was)} edi.\n\nTo'g'rilasam:\n• ${S.fmtDay(d)} — ${T.bold(st, pid)} ✅`;
      if (plan.kind === 'late') text += `\n• ${S.fmtDay(plan.own)} — hech kim (${T.esc(B.short(st, pid))}ning o'z kuni edi)`;
      if (plan.planned != null) text += `\n• ${T.bold(st, plan.planned)} — ${plan.plannedNext ? S.fmtDay(plan.plannedNext) : 'keyinroq'} turadi`;
      const t = S.dutyOn(st, c.today);
      text += `\n\nBoshqa hech kim surilmaydi. Bugun: ${t == null ? "navbatchi yo'q" : T.bold(st, t)}.`;
      return say(msg, `${text}\n\nTo'g'rilaymi?`, {
        reply_markup: B.kb([[B.btn("✅ To'g'rilash", `st:${d}:${pid}`), B.btn('Bekor', 'cx:x')]]),
      });
    }

    case 'smalltalk':
      return say(msg, pick(TALK[o.talk] || TALK.other));

    case 'clarify':
      return say(msg, pick(CLARIFY));

    case 'unknown':
      return say(msg, pick(UNKNOWN));

    default:
      return say(msg, NOT_UNDERSTOOD);
  }
}
