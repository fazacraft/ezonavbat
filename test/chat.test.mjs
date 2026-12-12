// Free-text layer: the model's JSON is faked, the bot's decisions are real.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, resetApi, resetDb } from 'sdk';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import { loadState } from '../tgcloud/lib/store.js';
import { dutyOn, nextDateOf } from '../tgcloud/lib/schedule.js';
import { OWNER_ID } from '../tgcloud/lib/config.js';
import { TALK } from '../tgcloud/lib/chat.js';

let id = 1;
let modelOut = null;
let modelDown = false;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('/api/chat')) return realFetch(url, opts);
  if (modelDown) throw new Error('ECONNREFUSED');
  const base = { person: null, other_person: null, date: null, end_date: null, reason: null, talk: null };
  return { ok: true, json: async () => ({ message: { content: JSON.stringify({ ...base, ...modelOut }) } }) };
};

const say = (text) => onMessage({ message_id: id++, from: { id: OWNER_ID, is_bot: false, first_name: 'E' }, chat: { id: OWNER_ID, type: 'private' }, text });
const press = (data) => onCallback({ id: String(id++), from: { id: OWNER_ID, is_bot: false, first_name: 'E' }, data, message: { message_id: 999, chat: { id: OWNER_ID, type: 'private' } } });
const last = () => calls.filter((c) => c.method === 'sendMessage').at(-1).params;
const buttons = (p) => (p?.reply_markup?.inline_keyboard || []).flat().map((b) => b.callback_data).filter(Boolean);

beforeEach(() => {
  process.env.AI = '1';
  Date.now = () => Date.parse('2026-12-12T10:00:00+05:00');
  resetDb(); resetApi(); modelDown = false;
});

test('who: tomorrow', async () => {
  modelOut = { intent: 'who', date: '2026-12-13' };
  await say('ertaga kim?');
  assert.match(last().text, /^Ertaga, 13\.12 \(Yakshanba\) navbatchi — <b>Rahmatqulov/);
});

test('assign → place menu with confirm buttons; nothing changes before pressing', async () => {
  const s0 = await loadState();
  const kb = s0.people.findIndex((n) => n.startsWith('Karimov Bilol'));
  modelOut = { intent: 'assign', person: 'Karimov Bilol', date: '2026-12-12' };
  await say('bugun shu Karimov Bilolni navbatchi qilamiz');
  assert.ok(buttons(last()).includes(`sp:2026-12-12:${kb}:p`));
  assert.notEqual(dutyOn(await loadState(), '2026-12-12'), kb);
  await press(`sp:2026-12-12:${kb}:p`);
  assert.equal(dutyOn(await loadState(), '2026-12-12'), kb);
});

test('cant_come without a name → the can\'t-come menu for today\'s person', async () => {
  modelOut = { intent: 'cant_come', date: '2026-12-12', reason: 'sick' };
  await say('bugungi navbatchi kasal ekan');
  assert.match(last().text, /Qadamov[^]*kela olmaydi/);
  assert.ok(buttons(last()).includes('fo:2026-12-12:n'));
});

test('cant_come for someone who is not on duty that day → explains, changes nothing', async () => {
  modelOut = { intent: 'cant_come', person: 'Fozilov', date: '2026-12-12' };
  await say('Fozilov bugun kela olmaydi');
  assert.match(last().text, /navbatchi emas \(navbatchi — <b>Qadamov/);
  assert.deepEqual(buttons(last()), []);
});

test('swap → confirm → both dates exchanged', async () => {
  const s0 = await loadState();
  const a = s0.people.findIndex((n) => n.startsWith('Rahmatullayev'));
  const b = s0.people.findIndex((n) => n.startsWith('Salimov'));
  const [da, db] = [nextDateOf(s0, a, '2026-12-12'), nextDateOf(s0, b, '2026-12-12')];
  modelOut = { intent: 'swap', person: 'Rahmatullayev', other_person: 'Salimov' };
  await say('Rahmatullayev bilan Salimovni almashtir');
  assert.deepEqual(buttons(last()), [`sx:${da}:${db}`, 'cx:x']);
  await press(`sx:${da}:${db}`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, da), b);
  assert.equal(dutyOn(s1, db), a);
});

test('absent without an end date → asks until when; with both dates → confirm → saved', async () => {
  modelOut = { intent: 'absent', person: 'Fozilov', date: '2026-12-20', reason: 'trip' };
  await say('Fozilov 15-dan komandirovkaga ketadi');
  assert.match(last().text, /qaysi sanagacha/);
  modelOut = { intent: 'absent', person: 'Fozilov', date: '2026-12-20', end_date: '2026-12-30', reason: 'trip' };
  await say('Fozilov 15-dan 25-gacha komandirovkada');
  assert.match(last().text, /20\.12–30\.12 bo'lmaydi \(komandirovkada\)/);
  await press('ab:x');
  const s = await loadState();
  assert.equal(s.absences.length, 1);
});

test('left_job → the usual remove confirmation', async () => {
  modelOut = { intent: 'left_job', person: 'Rasulov Ravshanjon' };
  await say('Rasulov Ravshanjon uvolilsya');
  assert.match(last().text, /ro'yxatidan chiqariladi[^]*Tasdiqlaysizmi/);
});

test('unknown name → says so, no buttons', async () => {
  modelOut = { intent: 'left_job', person: 'Vali' };
  await say('Вали энди бизда ишламайди');
  assert.match(last().text, /ro'yxatda topilmadi/);
});

test('smalltalk → a hand-written phrase of that kind', async () => {
  modelOut = { intent: 'smalltalk', talk: 'thanks' };
  await say('rahmat');
  assert.ok(TALK.thanks.includes(last().text));
});

test('model down → polite fallback, commands still work', async () => {
  modelDown = true;
  await say('ertaga Karimov kasal');
  assert.match(last().text, /tushunadigan qismim ishlamayapti/);
  await say('/ertaga');
  assert.match(last().text, /Rahmatqulov/);
});

test('past dates are refused', async () => {
  modelOut = { intent: 'assign', person: 'Fozilov', date: '2026-12-01' };
  await say('1-dekabrda Fozilov turgan edi');
  assert.match(last().text, /O'tgan kunni/);
});

test('a step left open long ago (/shablon) does not swallow free text', async () => {
  await say('/shablon');
  Date.now = () => Date.parse('2026-12-12T11:00:00+05:00'); // an hour later
  modelOut = { intent: 'who', date: '2026-12-13' };
  await say('ertaga kim navbatchi?');
  assert.match(last().text, /^Ertaga, 13\.12/);
});

test('a fresh step still gets the answer', async () => {
  await say('/shablon');
  await say('{ism}, bugun navbatchisiz');
  assert.doesNotMatch(last().text, /^Ertaga/);
  assert.equal((await loadState()).templates.morning, '{ism}, bugun navbatchisiz');
});

test('stood: "kecha X turgan edi", X\'s own day was the day before → X counts on that day; nobody else moves', async () => {
  Date.now = () => Date.parse('2026-12-14T10:00:00+05:00');
  const s0 = await loadState();
  const qad = s0.people.findIndex((n) => n.startsWith('Qadamov'));
  const rq = s0.people.findIndex((n) => n.startsWith('Rahmatqulov'));
  const ru = s0.people.findIndex((n) => n.startsWith('Rahmatullayev'));
  assert.equal(dutyOn(s0, '2026-12-12'), qad);
  assert.equal(dutyOn(s0, '2026-12-13'), rq);
  modelOut = { intent: 'stood', person: 'Qadamov', date: '2026-12-13' };
  await say('kecha Qadamov aka turgan ediku');
  assert.match(last().text, /13\.12[^]*Qadamov[^]*✅[^]*12\.12[^]*hech kim[^]*Rahmatqulov[^]*25\.01[^]*surilmaydi[^]*Bugun: <b>Rahmatullayev/);
  assert.deepEqual(buttons(last()), [`st:2026-12-13:${qad}`, 'cx:x']);
  assert.equal(dutyOn(await loadState(), '2026-12-13'), rq, 'nothing changes before pressing');
  await press(`st:2026-12-13:${qad}`);
  const s1 = await loadState();
  assert.equal(dutyOn(s1, '2026-12-13'), qad);
  assert.equal(dutyOn(s1, '2026-12-12'), null);
  assert.equal(dutyOn(s1, '2026-12-14'), ru);
  assert.equal(nextDateOf(s1, rq, '2026-12-14', 60), '2027-01-25');
});

test('stood: the planned person anyway → offers to mark the day', async () => {
  Date.now = () => Date.parse('2026-12-14T10:00:00+05:00');
  modelOut = { intent: 'stood', person: 'Rahmatqulov', date: '2026-12-13' };
  await say('kecha Rahmatqulov turdi');
  assert.match(last().text, /navbatchi <b>Rahmatqulov[^]*edi/);
  assert.deepEqual(buttons(last()), ['yd:2026-12-13:y', 'cx:x']);
});

test('stood about today/future → no change, explains', async () => {
  modelOut = { intent: 'stood', person: 'Rahmatullayev', date: '2026-12-14' };
  await say('Rahmatullayev turgan edi');
  assert.match(last().text, /hali o'tmagan/);
  assert.deepEqual(buttons(last()), []);
});

test('simple questions are answered from the table without the model', async () => {
  modelDown = true;
  await say('bugun kim ekan jigar');
  assert.match(last().text, /^Bugun, 12\.12 \(Shanba\) navbatchi — <b>Qadamov/);
  await say('kecha kim turgan edi?');
  assert.match(last().text, /^Kecha, 11\.12 \(Juma\) navbatchi — <b>Pardayev/);
  await say("Ramazon aka qachon bo'ldi ?");
  assert.match(last().text, /<b>Pardayev Ramazon[^<]*<\/b>: oxirgi marta 11\.12 \(Juma\) turgan; keyingi navbati — /);
  await say('ertaga kim?');
  assert.match(last().text, /^Ertaga, 13\.12/);
});
