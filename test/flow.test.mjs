// End-to-end flow tests against the in-memory sdk mock.
// Run: node --import ./test/mock/loader.mjs --test test/flow.test.mjs

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, config, resetApi, resetDb } from 'sdk';
import { deflateRawSync } from 'node:zlib';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import { loadState } from '../tgcloud/lib/store.js';
import { dutyOn, addDays } from '../tgcloud/lib/schedule.js';
import * as S2 from '../tgcloud/lib/schedule.js';
import { OWNER_ID, USERBOT_ID, EZOZA_ID } from '../tgcloud/lib/config.js';

const GROUP = -1001234567890;
const MIRVOSITOV_USER = 5550001;
const RANDOM_USER = 5550002;
let realNow;
let msgId = 1;

function at(iso, hm) {
  const t = Date.parse(`${iso}T${hm}:00+05:00`);
  Date.now = () => t;
}

const user = (id, first = 'User') => ({ id, is_bot: false, first_name: first });
const dm = (from, text) => onMessage({ message_id: msgId++, from: user(from), chat: { id: from, type: 'private' }, text });
const inGroup = (from, text, extra = {}) => onMessage({ message_id: msgId++, from: user(from), chat: { id: GROUP, type: 'supergroup', title: 'Office' }, text, ...extra });
const press = (from, data, message = { message_id: 999, chat: { id: from, type: 'private' } }) =>
  onCallback({ id: String(msgId++), from: user(from, 'Presser'), data, message });

const sent = (pred = () => true) => calls.filter((c) => c.method === 'sendMessage' && pred(c.params));
const lastSent = (pred) => sent(pred).at(-1)?.params;
const toGroup = () => sent((p) => p.chat_id === GROUP);
const toOwner = () => sent((p) => p.chat_id === OWNER_ID);
const buttons = (p) => (p?.reply_markup?.inline_keyboard || []).flat().filter((b) => b.callback_data).map((b) => b.callback_data);
const copies = (p) => (p?.reply_markup?.inline_keyboard || []).flat().filter((b) => b.copy_text).map((b) => b.copy_text.text);
const alerts = () => calls.filter((c) => c.method === 'answerCallbackQuery').map((c) => c.params.text);
const reset = () => { calls.length = 0; };

beforeEach(async () => {
  realNow ??= Date.now;
  resetDb();
  resetApi();
  at('2026-12-12', '09:00');
  await inGroup(OWNER_ID, '/ulash');
  reset();
});

test('morning tick → DM to approver; ✅ → tagged-or-bold announcement in group', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  const d = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(d.text, /Qadamov Javohirbek/);
  assert.ok(buttons(d).includes('ok:2026-12-12'));
  // duplicate tick is ignored
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  assert.equal(toOwner().length, 1);

  await press(OWNER_ID, 'ok:2026-12-12');
  const g = toGroup().at(-1).params;
  assert.match(g.text, /Assalomu alaykum!\n\nBugungi navbatchimiz — <b>Qadamov Javohirbek Azizbek o'g'li<\/b>\. Oldindan rahmat!/);
  // approving twice is refused
  await press(OWNER_ID, 'ok:2026-12-12');
  assert.match(alerts().at(-1), /allaqachon/);
  assert.equal(toGroup().length, 1);
});

test('stale/foreign ticks are ignored', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-11 m');
  await dm(RANDOM_USER, '#tick 2026-12-12 m');
  assert.equal(toOwner().length, 0);
});

test('swap before approval via menu, then approve the new person', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'sw:2026-12-12');
  const menu = calls.filter((c) => c.method === 'editMessageText').at(-1).params;
  assert.ok(buttons(menu).includes('sx:2026-12-12:2026-12-13'));
  const s0 = await loadState();
  const tomorrow = dutyOn(s0, '2026-12-13');
  await press(OWNER_ID, 'sx:2026-12-12:2026-12-13');
  assert.equal(toGroup().length, 0); // nothing announced yet
  await press(OWNER_ID, 'ok:2026-12-12');
  assert.match(toGroup().at(-1).params.text, new RegExp(s0.people[tomorrow].split(' ')[0]));
});

test('/sur 13.12 -1 and /hafta, /bugun, /navbat, /tarix answer', async () => {
  const s0 = await loadState();
  const d6 = dutyOn(s0, '2026-12-14');
  await dm(OWNER_ID, '/sur 13.12 -1');
  assert.equal(dutyOn(await loadState(), '2026-12-13'), d6);
  reset();
  for (const cmd of ['/hafta', '/bugun', '/ertaga', '/navbat Fozilov', '/tarix', '/qarzdorlar', '/vazifalar', '/help']) {
    await dm(OWNER_ID, cmd);
  }
  const texts = sent((p) => p.chat_id === OWNER_ID).map((c) => c.params.text);
  assert.equal(texts.length, 8);
  assert.match(texts[0], /Keyingi 7 kun/);
  assert.match(texts[1], /Bugun, 12\.12 \(Shanba\): <b>Qadamov/);
  assert.match(texts[3], /Fozilov Fazliddin Abdumutal o'g'li: \d\d\.\d\d/);
  assert.match(texts[4], /surildi/);
  assert.match(texts[6], /Navbatchining vazifalari/);
  assert.match(texts[7], /\/almashtir/);
  // admin-only command refused for a normal user
  await dm(RANDOM_USER, '/almash 13.12 14.12');
  assert.match(lastSent((p) => p.chat_id === RANDOM_USER).text, /faqat E'zoza/);
});

test("approver DM falls back to owner when E'zoza hasn't started the bot", async (t) => {
  // simulate production config: APPROVER = E'zoza (blocked) → owner gets it with a note
  const cfg = await import('../tgcloud/lib/config.js');
  if (cfg.APPROVER_ID !== EZOZA_ID) return t.skip('APPROVER_ID is OWNER during testing');
  config.blockedDM.add(EZOZA_ID);
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /yetkazib bo'lmadi/);
});

test('/almashtir Karimov Bilolni Fozilov Fazliddinga swaps their next dates', async () => {
  const s0 = await loadState();
  const kb = s0.people.findIndex((n) => n.startsWith('Karimov Bilol'));
  const fz = s0.people.findIndex((n) => n.startsWith('Fozilov'));
  const find = (s, p) => { for (let k = 0; k < 90; k++) { const d = addDays('2026-12-12', k); if (dutyOn(s, d) === p) return d; } };
  const [dk, df] = [find(s0, kb), find(s0, fz)];
  await dm(OWNER_ID, '/almashtir Karimov Bilolni Fozilov Fazliddinga');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Almashtirildi/);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, dk), fz);
  assert.equal(dutyOn(s1, df), kb);
  await dm(RANDOM_USER, '/almashtir Karimov Bilolni Fozilov Fazliddinga');
  assert.match(lastSent((p) => p.chat_id === RANDOM_USER).text, /faqat E'zoza/);
  await dm(OWNER_ID, '/almashtir Fozilov bilan Kim Vladislav');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Almashtirildi|Format/);
});

test("/shablon: E'zoza sets her own group text; {ism} required; reset", async () => {
  await dm(OWNER_ID, '/shablon');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Bugungi navbatchimiz — \{ism\}/);
  await dm(OWNER_ID, 'salom hammaga'); // pending answer without {ism}
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /\{ism\} bo'lishi kerak/);
  await dm(OWNER_ID, '/shablon {ism}, bugun navbatchisiz ({sana}, {kun}) <3');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /<b>Qadamov Javohirbek Azizbek o'g'li<\/b>, bugun navbatchisiz \(12\.12, Shanba\) &lt;3/);
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  assert.equal(toGroup().at(-1).params.text, "<b>Qadamov Javohirbek Azizbek o'g'li</b>, bugun navbatchisiz (12.12, Shanba) &lt;3");
  await dm(RANDOM_USER, '/shablon {ism} hey');
  assert.match(lastSent((p) => p.chat_id === RANDOM_USER).text, /faqat E'zoza/);
  await dm(OWNER_ID, '/shablon standart');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Bugungi navbatchimiz/);
});

test("only E'zoza/owner can use the bot: others get one line in private, silence in the group", async () => {
  await dm(RANDOM_USER, '/bugun');
  assert.match(lastSent((p) => p.chat_id === RANDOM_USER).text, /faqat E'zoza foydalanadi/);
  reset();
  await inGroup(RANDOM_USER, '/hafta');
  await inGroup(RANDOM_USER, '/ulash');
  assert.equal(sent().length, 0);
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  config.admins.add(RANDOM_USER); // even a group admin
  await press(RANDOM_USER, 'ok:2026-12-12');
  assert.match(alerts().at(-1), /faqat E'zoza/);
  assert.equal(toGroup().length, 0);
});

test('/bogla (reply in group) links a person → announcement tags them', async () => {
  await inGroup(OWNER_ID, '/bogla Qadamov', { reply_to_message: { message_id: 5, from: user(MIRVOSITOV_USER, 'Fayzulloh') } });
  assert.match(lastSent((p) => p.chat_id === GROUP).text, /Ulandi/);
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  assert.match(toGroup().at(-1).params.text, /<a href="tg:\/\/user\?id=5550001">Qadamov/);
});

test("🤒 can't come → menu (no reason asked) → typed name → swap; group gets only the new name", async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  await press(OWNER_ID, 'fm:2026-12-12');
  const menu = calls.filter((c) => c.method === 'editMessageText').at(-1).params;
  assert.match(menu.text, /kela olmaydi/);
  const s00 = await loadState();
  assert.deepEqual(buttons(menu), ['fo:2026-12-12:n', 'sn:2026-12-12', 'nx:2026-12-12:s', `lv:2026-12-12:${dutyOn(s00, '2026-12-12')}`, 'bk:2026-12-12']);

  const s0 = await loadState();
  const fz = s0.people.findIndex((n) => n.startsWith('Fozilov'));
  const mirv = dutyOn(s0, '2026-12-12');
  let fzDate; for (let k = 1; k < 90 && !fzDate; k++) if (dutyOn(s0, addDays('2026-12-12', k)) === fz) fzDate = addDays('2026-12-12', k);
  await press(OWNER_ID, 'sn:2026-12-12');
  await dm(OWNER_ID, 'Fozilov Fazliddin');
  assert.deepEqual(buttons(lastSent((p) => p.chat_id === OWNER_ID)), [`sp:2026-12-12:${fz}:s`, `sp:2026-12-12:${fz}:p`, 'bk:2026-12-12']);
  await press(OWNER_ID, `sp:2026-12-12:${fz}:s`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-12'), fz);
  assert.equal(dutyOn(s1, fzDate), mirv);
  const rep = toGroup().at(-1).params.text;
  assert.match(rep, /Bugungi navbatchi o'zgardi: <b>Fozilov/);
  assert.doesNotMatch(rep, /Qadamov|kasal/);
});

test('morning DM is short: ✅ / 📋 copy / 🔁 / 🤒, no extra notes', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  const d = lastSent((p) => p.chat_id === OWNER_ID);
  assert.equal(d.text, "<b>Bugun, 12.12 (Shanba)</b>\nNavbatchi: <b>Qadamov Javohirbek Azizbek o'g'li</b>\n\nGuruhga yuboraymi?");
  assert.deepEqual(buttons(d), ['ok:2026-12-12', 'sw:2026-12-12', 'fm:2026-12-12']);
  assert.deepEqual(copies(d), ["Assalomu alaykum!\n\nBugungi navbatchimiz — Qadamov Javohirbek Azizbek o'g'li. Oldindan rahmat!\n\nVazifalar: /vazifalar"]);
});

test('evening: nothing is sent to workers; E\'zoza gets tomorrow preview', async () => {
  await inGroup(OWNER_ID, '/bogla Mustafoyev', { reply_to_message: { message_id: 6, from: user(RANDOM_USER, 'B') } });
  at('2026-12-12', '17:30');
  reset();
  await dm(USERBOT_ID, '#tick 2026-12-12 e');
  assert.equal(sent((p) => p.chat_id === RANDOM_USER).length, 0);
  assert.equal(toGroup().length, 0);
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Ertaga, 13\.12/);
});

test('no group connected: 📋 copies her template text; ✅ Yubordim just marks the day', async () => {
  const s = await loadState(); s.groupId = null;
  const { saveState } = await import('../tgcloud/lib/store.js'); await saveState(s);
  await dm(OWNER_ID, '/shablon {ism}, bugun navbatchisiz.');
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  const d = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(d.text, /nusxalanadi/);
  assert.deepEqual(copies(d), ["Qadamov Javohirbek Azizbek o'g'li, bugun navbatchisiz."]); // 📋 copies to the clipboard on tap
  assert.equal(buttons(d)[0], 'dn:2026-12-12');
  reset();
  await press(OWNER_ID, 'ok:2026-12-12');
  const clean = lastSent((p) => p.chat_id === OWNER_ID);
  assert.equal(clean.text, "<b>Qadamov Javohirbek Azizbek o'g'li</b>, bugun navbatchisiz.");
  assert.deepEqual(copies(clean), ["Qadamov Javohirbek Azizbek o'g'li, bugun navbatchisiz."]);
  assert.match(alerts().at(-1), /forward/);
  // a later change also comes to her as ready text
  await press(OWNER_ID, 'fo:2026-12-12:n');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /^Bugungi navbatchi o'zgardi/);
  assert.equal(toGroup().length, 0);
});

test('group connected: 📋 copies the text; old 📋 (tx) button still sends it to E\'zoza', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  assert.equal(copies(lastSent((p) => p.chat_id === OWNER_ID)).length, 1);
  reset();
  await press(OWNER_ID, 'tx:2026-12-12');
  assert.equal(toGroup().length, 0);
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /^Assalomu alaykum!/);
});

test('⏭ sick after approval: tomorrow\'s person stands today, the sick one tomorrow — nobody else moves', async () => {
  const s0 = await loadState();
  const today = '2026-12-12';
  const [a, b, c2] = [0, 1, 2].map((k) => dutyOn(s0, addDays(today, k)));
  await dm(USERBOT_ID, `#tick ${today} m`);
  await press(OWNER_ID, `ok:${today}`);
  await press(OWNER_ID, `fo:${today}:n`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, today), b);
  assert.equal(dutyOn(s1, addDays(today, 1)), a);
  assert.equal(dutyOn(s1, addDays(today, 2)), c2);
  assert.match(toGroup().at(-1).params.text, /^Bugungi navbatchi o'zgardi/);
});

test('🔁 people who owe a turn are offered first; picking one fills the day', async () => {
  const s0 = await loadState();
  const qad = dutyOn(s0, '2026-12-12');
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'nx:2026-12-12:s'); // nobody today → Qadamov owes
  at('2026-12-13', '09:00');
  reset();
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  await press(OWNER_ID, 'sw:2026-12-13');
  const d = calls.filter((x) => x.method === 'editMessageText').at(-1).params;
  assert.deepEqual(buttons(d)[0], `db:2026-12-13:${qad}`);
  await press(OWNER_ID, `db:2026-12-13:${qad}`);
  assert.equal(dutyOn(await loadState(), '2026-12-13'), qad);
});

test('⬜ nobody today after approval: group told; the button says when that person stands', async () => {
  const s0 = await loadState();
  const qad = dutyOn(s0, '2026-12-12');
  const rq = dutyOn(s0, '2026-12-13');
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  await press(OWNER_ID, 'fm:2026-12-12');
  const label = calls.filter((c) => c.method === 'editMessageText').at(-1).params.reply_markup.inline_keyboard[2][0].text;
  assert.equal(label, '⬜ Bu kuni hech kim (Qadamov Javohirbek 25.01 turadi)');
  await press(OWNER_ID, 'nx:2026-12-12:s');
  const s = await loadState();
  assert.equal(dutyOn(s, '2026-12-12'), null);
  assert.equal(dutyOn(s, '2026-12-13'), rq); // nobody else moves
  assert.equal(S2.nextDateOf(s, qad, '2026-12-13', 60), '2027-01-25');
  assert.match(toGroup().at(-1).params.text, /navbatchilik bo'lmaydi/);
});

test('buttons on older messages still work (fo:<date>:<reason>:<opt>)', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'fo:2026-12-12:k:e');
  assert.equal(dutyOn(await loadState(), '2026-12-12'), null);
  await dm(OWNER_ID, '/qarzdorlar');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Qadamov/);
});

test('12.12: Qadamov (04.12 Muxiddinov stood in, Mirvositov left the job)', async () => {
  await dm(OWNER_ID, '/hafta');
  const h = lastSent((p) => p.chat_id === OWNER_ID).text;
  assert.match(h, /81 kishidan 36 tasi/);
  assert.match(h, /12\.12 Sha — Qadamov Javohirbek[^\n]*\n13\.12 Yak — Rahmatqulov Iskandar/);
  assert.doesNotMatch(h, /Mirvositov|Muxiddinov|Mustafoyev/);
});

test('typed name → place menu → put (only this day): the planned person owes, the stand-in keeps their own day', async () => {
  at('2026-12-13', '09:00');
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  const s0 = await loadState();
  const rq = s0.people.findIndex((n) => n.startsWith('Rahmatqulov'));
  const rr = s0.people.findIndex((n) => n.startsWith('Rasulov Ravshanjon'));
  await press(OWNER_ID, 'sn:2026-12-13');
  await dm(OWNER_ID, 'Rasulov Ravshanjon');
  assert.ok(buttons(lastSent((p) => p.chat_id === OWNER_ID)).includes(`sp:2026-12-13:${rr}:p`));
  await press(OWNER_ID, `sp:2026-12-13:${rr}:p`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-13'), rr);
  assert.equal(dutyOn(s1, '2026-12-15'), rr); // still on his own day
  assert.equal(S2.nextDateOf(s1, rq, '2026-12-14', 60), '2027-01-25');
});

test('/yoq with dates: their day in that period is swapped with the first person after they are back', async () => {
  const s0 = await loadState();
  const p5 = dutyOn(s0, '2026-12-13');
  const p7 = dutyOn(s0, '2026-12-15');
  const p6 = dutyOn(s0, '2026-12-14');
  await dm(OWNER_ID, `/yoq ${s0.people[p5].split(' ')[0]} 13.12-14.12 komandirovka`);
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Saqlandi[\s\S]*o'rin almashdi/);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-13'), p7);
  assert.equal(dutyOn(s1, '2026-12-14'), p6);
  assert.equal(dutyOn(s1, '2026-12-15'), p5);
});

test("/yo'q Familiya → confirm → removed; their day stays (a gap), nobody else moves", async () => {
  const s0 = await loadState();
  const rr = s0.people.findIndex((n) => n.startsWith('Rasulov Ravshanjon'));
  const d = (await import('../tgcloud/lib/schedule.js')).nextDateOf(s0, rr, '2026-12-12');
  const after = dutyOn(s0, addDays(d, 1));
  await dm(OWNER_ID, "/yo'q Rasulov Ravshanjon");
  const ask = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(ask.text, /ro'yxatidan chiqariladi/);
  assert.equal(dutyOn(await loadState(), d), rr); // nothing changed before confirming
  await press(OWNER_ID, buttons(ask)[0]);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, d), null);
  assert.equal(dutyOn(s1, addDays(d, 1)), after);
  for (let k = 0; k < 120; k++) assert.notEqual(dutyOn(s1, addDays('2026-12-12', k)), rr);
});

const edits = () => calls.filter((c) => c.method === 'editMessageText').map((c) => c.params);

test('/qosh asks first; ✅ adds the new person at the end of the current round', async () => {
  await dm(OWNER_ID, '/qosh Testov Test Testovich');
  const ask = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(ask.text, /26\.01 \(Seshanba\) da turadi[\s\S]*qo'shilsinmi\?/);
  assert.equal((await loadState()).people.includes('Testov Test Testovich'), false); // nothing yet
  await press(OWNER_ID, buttons(ask)[0]);
  const s = await loadState();
  assert.ok(s.people.includes('Testov Test Testovich'));
  assert.match(edits().at(-1).text, /Navbati: 26\.01/);
  // the same name twice is refused
  await dm(OWNER_ID, '/qosh Testov Test Testovich');
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /ro'yxatda bor/);
});

test("forgot to announce: next morning E'zoza is asked; ❌ → nobody yesterday, that person owes; today stays", async () => {
  const s0 = await loadState();
  const [p7, p8] = [dutyOn(s0, '2026-12-12'), dutyOn(s0, '2026-12-13')];
  await dm(USERBOT_ID, '#tick 2026-12-12 m'); // DM sent, nobody pressed anything
  at('2026-12-13', '09:00');
  reset();
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  const q = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(q.text, /Kecha, 12\.12 \(Shanba\), navbatchi <b>Qadamov[^<]*<\/b> edi — guruhga e'lon qilinganmi\?/);
  assert.deepEqual(buttons(q), ['yd:2026-12-12:y', 'yd:2026-12-12:n']);
  assert.equal(dutyOn(await loadState(), '2026-12-13'), p8); // until she answers, nothing changes
  await press(OWNER_ID, 'yd:2026-12-12:n');
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-12'), null);
  assert.equal(dutyOn(s1, '2026-12-13'), p8);
  assert.equal(S2.nextDateOf(s1, p7, '2026-12-13', 60), '2027-01-25');
  assert.match(edits().at(-1).text, /turmagan\.\nU 25\.01 \(Dushanba\) turadi/);
  // asked only once
  reset();
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  assert.equal(toOwner().length, 0);
});

test('forgot to announce: ✅ "Ha, turdi" keeps everything', async () => {
  const s0 = await loadState();
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  at('2026-12-13', '09:00');
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  await press(OWNER_ID, 'yd:2026-12-12:y');
  const s1 = await loadState();
  for (const d of ['2026-12-12', '2026-12-13', '2026-12-14']) assert.equal(dutyOn(s1, d), dutyOn(s0, d));
});

test('approved day is not asked about', async () => {
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  at('2026-12-13', '09:00');
  reset();
  await dm(USERBOT_ID, '#tick 2026-12-13 m');
  assert.equal(toOwner().length, 1);
});

test("🚪 left the job after the announcement: off the list, the day stays empty unless someone is picked; group told without a reason", async () => {
  const s0 = await loadState();
  const [p7, p8] = [dutyOn(s0, '2026-12-12'), dutyOn(s0, '2026-12-13')];
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  await press(OWNER_ID, 'fm:2026-12-12');
  await press(OWNER_ID, `lv:2026-12-12:${p7}`);
  assert.match(edits().at(-1).text, /ishdan ketgan — ro'yxatdan chiqariladi/);
  assert.deepEqual(buttons(edits().at(-1)), [`lx:2026-12-12:${p7}:n`, `lx:2026-12-12:${p7}:w`, 'bk:2026-12-12']);
  await press(OWNER_ID, `lx:2026-12-12:${p7}:n`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-12'), null);
  assert.equal(dutyOn(s1, '2026-12-13'), p8);
  assert.equal(S2.nextDateOf(s1, p7, '2026-12-12'), null);
  assert.equal(S2.roundProgress(s1, '2026-12-13').total, 80);
  const g = toGroup().at(-1).params.text;
  assert.match(g, /navbatchilik bo'lmaydi/);
  assert.doesNotMatch(g, /Qadamov|ishdan/);
});

test('🚪 left the job → ✍️ another person typed in', async () => {
  const s0 = await loadState();
  const p7 = dutyOn(s0, '2026-12-12');
  const fz = s0.people.findIndex((n) => n.startsWith('Fozilov'));
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, `lx:2026-12-12:${p7}:w`);
  await dm(OWNER_ID, 'Fozilov Fazliddin');
  await press(OWNER_ID, `sp:2026-12-12:${fz}:p`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-12'), fz);
  assert.equal(S2.nextDateOf(s1, p7, '2026-12-12'), null);
});

test("/yo'q for today's own person removes from today (not tomorrow)", async () => {
  const s0 = await loadState();
  const [p7, p8] = [dutyOn(s0, '2026-12-12'), dutyOn(s0, '2026-12-13')];
  await dm(USERBOT_ID, '#tick 2026-12-12 m');
  await press(OWNER_ID, 'ok:2026-12-12');
  await dm(OWNER_ID, '/yoq Qadamov');
  await press(OWNER_ID, buttons(lastSent((p) => p.chat_id === OWNER_ID))[0]);
  assert.equal(dutyOn(await loadState(), '2026-12-12'), null); // today's day is a gap now (E'zoza picks someone)
  assert.equal(dutyOn(await loadState(), '2026-12-13'), p8);
});

test("/royxat text: shows +/-/renamed and the next days; nothing changes before ✅", async () => {
  const s0 = await loadState();
  const active = S2.activeRoster(s0, '2026-12-12').map((p) => s0.people[p]);
  const names = active.filter((n) => !n.startsWith('Rasulov Ravshanjon')); // Rasulov Ravshanjon left
  const iKim = names.findIndex((n) => n.startsWith('Kim Vladislav'));
  names[iKim] = 'Kim Vladislav Sergeyevich'; // spelling fixed → same person
  names.push('Yangi Xodim Testovich'); // new
  await dm(OWNER_ID, '/royxat');
  await dm(OWNER_ID, names.map((n, i) => `${i + 1}. ${n}`).join('\n'));
  const pr = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(pr.text, /Yangi ro'yxat: 81 kishi<\/b> \(hozir 81\)/);
  assert.match(pr.text, /➕ Qo'shiladi \(1\)[^\n]*\n• Yangi Xodim Testovich/);
  assert.match(pr.text, /➖ Ro'yxatdan chiqadi \(1\):\n• Rasulov Ravshanjon/);
  assert.match(pr.text, /✏️ Ismi yangilanadi \(1\):\n• Kim Vladislav → Kim Vladislav Sergeyevich/);
  assert.match(pr.text, /12\.12 — Qadamov/);
  assert.deepEqual(buttons(pr), ['nl:x', 'cx:x']);
  assert.deepEqual(await loadState(), s0);
  await press(OWNER_ID, 'nl:x');
  const s1 = await loadState();
  const kim = s0.people.findIndex((n) => n.startsWith('Kim Vladislav'));
  assert.equal(s1.people[kim], 'Kim Vladislav Sergeyevich');
  assert.equal(dutyOn(s1, '2026-12-01'), kim); // his past duty is kept
  assert.equal(S2.nextDateOf(s1, s0.people.findIndex((n) => n.startsWith('Rasulov Ravshanjon')), '2026-12-12'), null);
  const yangi = s1.people.indexOf('Yangi Xodim Testovich');
  assert.equal(S2.nextDateOf(s1, yangi, '2026-12-12', 60), '2027-01-26'); // after the list days and Voxidov (owed)
  assert.equal(dutyOn(s1, '2026-12-15'), null); // the leaver's day is a gap — nobody else moved
  assert.equal(dutyOn(s1, '2026-12-16'), dutyOn(s0, '2026-12-16'));
});

test('/royxat with the same list → "no changes"', async () => {
  const s0 = await loadState();
  await dm(OWNER_ID, '/royxat ' + S2.activeRoster(s0, '2026-12-12').map((p) => s0.people[p]).join('\n'));
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /bir xil — o'zgartirish yo'q/);
});

// tiny xlsx (zip with sharedStrings + sheet1) for the document test
function makeXlsx(rows) {
  const strings = [];
  const si = (v) => { strings.push(v); return strings.length - 1; };
  const sheetRows = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${String.fromCharCode(65 + j)}${i + 1}" t="s"><v>${si(v)}</v></c>`).join('')}</row>`).join('');
  const files = {
    'xl/sharedStrings.xml': `<sst>${strings.map((v) => `<si><t>${v.replace(/&/g, '&amp;')}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data); centrals.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(centrals.length / 2, 8); end.writeUInt16LE(centrals.length / 2, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('/royxat by Excel file: header and dates ignored, names column found', async () => {
  const s0 = await loadState();
  const active = S2.activeRoster(s0, '2026-12-12').map((p) => s0.people[p]);
  const rows = [['Navbatchilik jadvali', ''], ['Sana', 'F.I.Sh.'], ...active.slice(0, 80).map((n, i) => [`0${i}.12`, n]), ['', 'Yangi Xodim Testovich']];
  config.files.set('F1', makeXlsx(rows));
  await onMessage({ message_id: msgId++, from: user(OWNER_ID), chat: { id: OWNER_ID, type: 'private' }, document: { file_id: 'F1', file_name: 'yangi.xlsx', file_size: 1000 } });
  const pr = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(pr.text, /Yangi ro'yxat: 81 kishi/);
  assert.match(pr.text, /➕ Qo'shiladi \(1\)[^\n]*\n• Yangi Xodim Testovich/);
  assert.match(pr.text, /➖ Ro'yxatdan chiqadi \(1\)/);
});

test('documents from other people are ignored; non-xlsx refused', async () => {
  await onMessage({ message_id: msgId++, from: user(OWNER_ID), chat: { id: OWNER_ID, type: 'private' }, document: { file_id: 'X', file_name: 'a.pdf', file_size: 10 } });
  assert.match(lastSent((p) => p.chat_id === OWNER_ID).text, /Faqat Excel/);
  reset();
  await onMessage({ message_id: msgId++, from: user(RANDOM_USER), chat: { id: RANDOM_USER, type: 'private' }, document: { file_id: 'F1', file_name: 'a.xlsx', file_size: 10 } });
  assert.match(lastSent().text, /faqat E'zoza/);
});

test("someone joins the group → E'zoza is asked; ➕ → typed full name → ✅ → on the list and linked for tags", async () => {
  const NEW = 5550777;
  await inGroup(RANDOM_USER, '', { new_chat_members: [{ id: NEW, is_bot: false, first_name: 'Sher', last_name: '🔒' }] });
  const ask = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(ask.text, /Guruhga yangi a'zo qo'shildi: <b>Sher 🔒<\/b>[\s\S]*ro'yxatiga qo'shaymi\?/);
  assert.deepEqual(buttons(ask), [`nj:${NEW}`, 'cx:x']);
  assert.equal(toGroup().length, 0); // silent in the group
  await press(OWNER_ID, `nj:${NEW}`);
  assert.match(edits().at(-1).text, /To'liq familiya va ismini yozing[\s\S]*Sher 🔒/);
  await dm(OWNER_ID, "Sherov Sherzod Akmal o'g'li");
  const conf = lastSent((p) => p.chat_id === OWNER_ID);
  assert.match(conf.text, /Yangi xodim: <b>Sherov Sherzod Akmal o'g'li<\/b>[\s\S]*qo'shilsinmi\?/);
  await press(OWNER_ID, 'ad:x');
  const s = await loadState();
  const pid = s.people.indexOf("Sherov Sherzod Akmal o'g'li");
  assert.ok(pid >= 0);
  const { pidOfUser } = await import('../tgcloud/lib/store.js');
  assert.equal(await pidOfUser(NEW), pid);
});

test('joining with a name that is already on the list → offers to link instead of adding', async () => {
  const NEW = 5550778;
  await inGroup(RANDOM_USER, '', { new_chat_members: [{ id: NEW, is_bot: false, first_name: 'Salimov', last_name: 'Ilhomjon' }] });
  const ask = lastSent((p) => p.chat_id === OWNER_ID);
  const s = await loadState();
  const sal = s.people.findIndex((n) => n.startsWith('Salimov Ilhomjon'));
  assert.deepEqual(buttons(ask), [`lk:${NEW}:${sal}`, `nj:${NEW}`, 'cx:x']);
  await press(OWNER_ID, `lk:${NEW}:${sal}`);
  const { pidOfUser } = await import('../tgcloud/lib/store.js');
  assert.equal(await pidOfUser(NEW), sal);
});
