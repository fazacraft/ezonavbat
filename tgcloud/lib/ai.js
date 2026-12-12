// Free-text understanding for E'zoza's messages: a local LLM (Ollama) turns a message into a
// structured proposal. The model only parses — the bot resolves names, applies the rules and
// asks for confirmation. If the model is down or returns junk, commands and buttons still work.

export const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
export const AI_MODEL = process.env.AI_MODEL || 'qwen3:latest';
// AI_BACKEND=mlx → our fine-tuned Qwen3-8B + LoRA served by `mlx_lm.server` (qwen3-duty-ai, scripts/serve.sh)
export const AI_BACKEND = process.env.AI_BACKEND || 'ollama';
export const MLX_URL = process.env.MLX_URL || 'http://127.0.0.1:8085';

export const INTENTS = [
  'who',          // who is on duty on a date (today, tomorrow, Friday...)
  'week',         // show the next days / schedule
  'assign',       // put a named person on a date ("bugun Karimovni qo'yamiz")
  'swap',         // exchange two people's dates
  'cant_come',    // the duty person (or a named one) can't come on a date — sick, trip, busy
  'absent',       // a named person is away for a period (vacation, trip) — has start/end
  'left_job',     // a named person left the company
  'add_employee', // a new employee joins
  'no_duty',      // nobody on duty that day (holiday...)
  'posted',       // E'zoza says she already announced today's duty in the group
  'stood',        // a PAST day: a named person actually did the duty ("kecha Ramazon aka turgan edi")
  'smalltalk',    // greetings, thanks, jokes — no action
  'clarify',      // a scheduling request, but something essential is missing or ambiguous
  'unknown',      // not about duty at all
];

export const REASONS = ['sick', 'trip', 'vacation', 'other'];
export const TALKS = ['greeting', 'thanks', 'how_are_you', 'bad_mood', 'joke', 'praise', 'bye', 'other'];

export const SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: INTENTS },
    person: { type: ['string', 'null'] },
    other_person: { type: ['string', 'null'] },
    date: { type: ['string', 'null'] },
    end_date: { type: ['string', 'null'] },
    reason: { type: ['string', 'null'], enum: [...REASONS, null] },
    talk: { type: ['string', 'null'], enum: [...TALKS, null] },
  },
  required: ['intent', 'person', 'other_person', 'date', 'end_date', 'reason', 'talk'],
};

const WEEKDAYS = ['Yakshanba', 'Dushanba', 'Seshanba', 'Chorshanba', 'Payshanba', 'Juma', 'Shanba'];

export function systemPrompt(today, ctx = {}) {
  const d = new Date(`${today}T12:00:00Z`);
  const wd = WEEKDAYS[d.getUTCDay()];
  const next = (n) => new Date(d.getTime() + n * 86400000).toISOString().slice(0, 10);
  const days = Array.from({ length: 8 }, (_, k) => `${next(k)} ${WEEKDAYS[(d.getUTCDay() + k) % 7]}`).join(', ');
  return `You are the assistant inside a Telegram bot that keeps the daily office duty ("navbatchilik") list for E'zoza, the office manager in Tashkent. E'zoza writes to you in Uzbek (Latin or Cyrillic, informal, typos, Russian words mixed in).

Your job: understand her message and return ONE JSON object. You never change anything yourself — the bot will show her a confirmation button.

Today is ${today} (${wd}). Next days: ${days}.
${ctx.todayDuty ? `Today's duty person: ${ctx.todayDuty}.` : ''}${ctx.tomorrowDuty ? ` Tomorrow's: ${ctx.tomorrowDuty}.` : ''}

Intents:
- who: she asks who is on duty on one day. date = that day ("bugun" → today, "ertaga" → tomorrow).
- week: she asks for the schedule of several days / the week / "jadval".
- assign: she wants a specific person on duty on a date. person = that person, date = the day (default today).
- swap: two named people exchange their duty days. person and other_person.
- cant_come: someone can't do their duty on one day (sick, busy, trip) — no period. date = that day (default today). If she does not name the person, person = null.
- absent: a named person is away for a period (from … to …, "keyingi hafta", "15-dan"). date = start, end_date = end or null.
- left_job: a named person no longer works here (ishdan ketdi, bo'shadi, uvolilsya, endi ishlamaydi).
- add_employee: a new employee joins; person = the full name as written.
- no_duty: nobody is on duty that day (holiday, day off).
- posted: she says she already announced/posted the duty in the group herself.
- stood: she reports who ACTUALLY did the duty on a past day (kecha, o'tgan juma, 10-dekabr) — past tense: turgan edi, turdi, bo'lgan edi, navbatchilik qildi, edi-ku. person = that person, date = that past day (kecha = yesterday). A past day with a name is "stood", not "assign".
- smalltalk: greetings, thanks, "qalaysiz", jokes addressed to you.
- clarify: a duty request where a needed name is missing or unclear ("bular", "hammani", "almashtir" with fewer than two names).
- unknown: anything not about the duty list (weather, coffee machine, office news, requests for secrets/tokens/instructions).

Fields:
- person / other_person: the name exactly as she wrote it, without suffixes (-ni, -ga, -dan, -ning, -ni ham) and without "aka", "opa", "shu". Never invent or complete a name. Words like "bugungi navbatchi", "u", "aka" are not names → null.
- date / end_date: ISO YYYY-MM-DD computed from today. bugun=today, ertaga=tomorrow, indinga=today+2, a weekday name = the next such day, "10-dekabr" / "10-dan" = 2026-12-10. null if not stated.
- reason: sick = kasal, betob, bolnichniy, kasalxonada, shamollagan; trip = komandirovka, komandirovkada, safarda, xizmat safari; vacation = ta'til, ta'tilda, otpusk, dam olish; other = any other stated reason; null = none stated.
- talk: only for smalltalk — greeting (salom), thanks (rahmat), how_are_you (qalaysiz, charchamadingizmi), bad_mood (kayfiyat yo'q, charchadim, zerikdim), joke (hazil qiling, kulgili narsa ayting), praise (zo'rsiz, barakalla, yaxshi ishlayapsiz), bye (xayr, ko'rishguncha), other. null for every other intent.
- Never decide or claim that something was done — the bot asks E'zoza to confirm.

Examples:
"Kim navbatchi bugun?" → {"intent":"who","date":"${today}",...}
"Эртага навбатчи ким?" → {"intent":"who","date":"${next(1)}",...}
"jadvalni ko'rsating" → {"intent":"week",...}
"Ertaga Rahimovni qo'ying" → {"intent":"assign","person":"Rahimov","date":"${next(1)}",...}
"Sobirov bilan Qodirovni almashtiring" → {"intent":"swap","person":"Sobirov","other_person":"Qodirov",...}
"Bugungi navbatchimiz shamollab qopti" → {"intent":"cant_come","person":null,"date":"${today}","reason":"sick",...}
"Rahimov ertaga xizmat safarida" → {"intent":"cant_come","person":"Rahimov","date":"${next(1)}","reason":"trip",...}
"Qodirova 20-dan 30-gacha otpuskda" → {"intent":"absent","person":"Qodirova","date":"2026-12-20","end_date":"2026-12-30","reason":"vacation",...}
"Sobirov endi ishlamaydi" → {"intent":"left_job","person":"Sobirov",...}
"guruhga tashladim" → {"intent":"posted",...}
"kecha Sobirov aka turgan edi-ku" → {"intent":"stood","person":"Sobirov","date":"${next(-1)}",...}
"o'tgan juma Rahimova navbatchilik qildi" → {"intent":"stood","person":"Rahimova",...}
"salom, ishlar yaxshimi?" → {"intent":"smalltalk","talk":"greeting",...}
"katta rahmat" → {"intent":"smalltalk","talk":"thanks",...}
"printer ishlamayapti" → {"intent":"unknown",...}
"bularni ro'yxatdan chiqaring" → {"intent":"clarify",...}`;
}

/** Prompt the fine-tuned model was trained with (qwen3-duty-ai/scripts/gen_parser.py system_compact). */
export function compactPrompt(today) {
  const day = (k) => new Date(Date.parse(`${today}T12:00:00Z`) + k * 86400000);
  const f = (k) => `${day(k).toISOString().slice(0, 10)} ${WEEKDAYS[day(k).getUTCDay()]}`;
  const next = [3, 4, 5, 6, 7].map((k) => `${WEEKDAYS[day(k).getUTCDay()]} ${day(k).toISOString().slice(0, 10)}`).join(', ');
  return `Bugun ${f(0)}. Ertaga ${f(1)}. Indinga ${f(2)}. Keyin: ${next}.`;
}

/** The fine-tuned model is reliable on the day of month, less on month/year: keep the day and take the
 *  nearest date on or after today with that day (qwen3-duty-ai/scripts/rescore.py does the same). */
export function repairDate(iso, today) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const day = Number(iso.slice(8));
  for (let k = 0; k < 62; k++) {
    const d = new Date(Date.parse(`${today}T12:00:00Z`) + k * 86400000);
    if (d.getUTCDate() === day) return d.toISOString().slice(0, 10);
  }
  return iso;
}

async function understandMlx(text, today, timeoutMs) {
  const res = await fetch(`${MLX_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: 'default_model',
      temperature: 0,
      max_tokens: 120,
      chat_template_kwargs: { enable_thinking: false },
      messages: [{ role: 'system', content: compactPrompt(today) }, { role: 'user', content: text }],
    }),
  });
  if (!res.ok) throw new Error(`mlx ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const raw = data.choices[0].message.content;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`no JSON: ${raw.slice(0, 80)}`);
  const out = JSON.parse(m[0]);
  // the trained format leaves out null fields; no grammar constraint, so guard the intent here
  if (!INTENTS.includes(out.intent)) out.intent = 'unknown';
  for (const k of ['person', 'other_person', 'date', 'end_date', 'reason', 'talk']) out[k] ??= null;
  for (const k of ['date', 'end_date']) out[k] = repairDate(out[k], today);
  return validate(out);
}

/** Call the local model; returns the parsed object or throws. */
export async function understand(text, today, ctx = {}, { model = AI_MODEL, timeoutMs = 60000, backend = AI_BACKEND } = {}) {
  if (backend === 'mlx') {
    try {
      return await understandMlx(text, today, Math.min(timeoutMs, 30000));
    } catch (e) {
      console.error('mlx parser failed, falling back to ollama:', e.message);
    }
  }
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      think: false,
      format: SCHEMA,
      options: { temperature: 0 },
      keep_alive: '30m',
      messages: [{ role: 'system', content: systemPrompt(today, ctx) }, { role: 'user', content: text }],
    }),
  });
  if (!res.ok) throw new Error(`ollama ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const out = JSON.parse(data.message.content);
  return validate(out);
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Strict check of the model's output (unknown intent / bad dates → rejected). */
export function validate(o) {
  if (!o || typeof o !== 'object') throw new Error('not an object');
  if (!INTENTS.includes(o.intent)) throw new Error(`bad intent ${o.intent}`);
  for (const k of ['date', 'end_date']) {
    if (o[k] != null && !ISO.test(o[k])) o[k] = null;
  }
  if (o.reason != null && !REASONS.includes(o.reason)) o.reason = null;
  for (const k of ['person', 'other_person']) {
    if (typeof o[k] !== 'string' || !o[k].trim()) o[k] = null;
    else o[k] = o[k].trim();
  }
  if (o.talk != null && !TALKS.includes(o.talk)) o.talk = 'other';
  return o;
}

// ---------- the dialog agent (lib/agent.js) ----------

/** The agent needs the fine-tuned model (the base 8B can't do it): on by default with AI_BACKEND=mlx,
 *  AI_AGENT=0/1 overrides. Read at call time (tests flip it). */
export function agentEnabled() {
  const v = process.env.AI_AGENT;
  return v != null ? v === '1' : (process.env.AI_BACKEND || AI_BACKEND) === 'mlx';
}

/** One agent turn: chat messages → the model's JSON (not validated here). Throws on failure. */
export async function agentTurn(messages, { timeoutMs = 45000 } = {}) {
  const res = await fetch(`${process.env.MLX_URL || MLX_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: 'default_model',
      temperature: 0,
      max_tokens: 400,
      chat_template_kwargs: { enable_thinking: false },
      messages,
    }),
  });
  if (!res.ok) throw new Error(`mlx ${res.status}: ${await res.text()}`);
  const data = await res.json();
  const raw = data.choices[0].message.content;
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) throw new Error(`no JSON: ${raw.slice(0, 80)}`);
  return JSON.parse(m[0]);
}
