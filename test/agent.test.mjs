// Dialog agent: the model's turns are faked, the bot's handling (questions, preview, ✅, rules) is real.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { calls, resetApi, resetDb } from 'sdk';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import { loadState, getDay, getKV } from '../tgcloud/lib/store.js';
import { dutyOn, findPerson } from '../tgcloud/lib/schedule.js';
import { OWNER_ID } from '../tgcloud/lib/config.js';

let id = 1;
let parserOut = null;
let agentQueue = [];
let agentDown = false;
let agentRequests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes('/api/chat')) {
    const base = { person: null, other_person: null, date: null, end_date: null, reason: null, talk: null };
    return { ok: true, json: async () => ({ message: { content: JSON.stringify({ ...base, ...parserOut }) } }) };
  }
  if (String(url).includes('/v1/chat/completions')) {
    if (agentDown) throw new Error('ECONNREFUSED');
    agentRequests.push(JSON.parse(opts.body));
    const out = agentQueue.shift();
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(out) } }] }) };
  }
  return realFetch(url, opts);
};

const say = (text) => onMessage({ message_id: id++, from: { id: OWNER_ID, is_bot: false, first_name: 'E' }, chat: { id: OWNER_ID, type: 'private' }, text });
const press = (data) => onCallback({ id: String(id++), from: { id: OWNER_ID, is_bot: false, first_name: 'E' }, data, message: { message_id: 999, chat: { id: OWNER_ID, type: 'private' } } });
const sent = () => calls.filter((c) => c.method === 'sendMessage');
const last = () => sent().at(-1).params;
const edited = () => calls.filter((c) => c.method === 'editMessageText').at(-1)?.params;
const buttons = (p) => (p?.reply_markup?.inline_keyboard || []).flat().map((b) => b.callback_data).filter(Boolean);
const pid = async (name) => findPerson(await loadState(), name, '2026-12-12')[0];

beforeEach(() => {
  process.env.AI = '1';
  process.env.AI_AGENT = '1';
  Date.now = () => Date.parse('2026-12-12T10:00:00+05:00');
  resetDb(); resetApi();
  agentQueue = []; agentRequests = []; agentDown = false;
});

const ASK = {
  mode: 'ask',
  text: "11.12 kuni jadvalda Pardayev Ramazon edi, Rahmatqulov Iskandarning o'z kuni — 13.12. Ular almashishganmi?",
  options: ['Almashishgan — Pardayev Ramazon 13.12 da turadi', "Faqat o'rniga turgan — Pardayev Ramazon keyingi bo'sh kunda, Rahmatqulov Iskandar 13.12 da ham turadi"],
};
const SWAP = { mode: 'plan', text: 'Rahmatqulov Iskandar va Pardayev Ramazon almashishgan: Rahmatqulov Iskandar — 11.12, Pardayev Ramazon — 13.12.', actions: [{ op: 'swap', date: '11.12', date2: '13.12' }] };

test('past correction: question with options → option → preview → ✅ changes exactly those days', async () => {
  parserOut = { intent: 'stood', person: 'Rahmatqulov', date: '2026-12-11' };
  agentQueue = [ASK, SWAP];
  await say('kecha Rahmatqulov turgan ediku');
  // the model saw the rules, the table and the named person
  const sys = agentRequests[0].messages[0].content;
  assert.match(sys, /Qoidalar:\n1\. Navbatchilik kunlari surilmaydi/);
  assert.match(sys, /11\.12 Juma: Pardayev Ramazon \[e'lon qilinmagan\]/);
  assert.match(sys, /Tilga olinganlar: Rahmatqulov Iskandar — 13\.12/);
  assert.match(last().text, /Ular almashishganmi\?[^]*1\. Almashishgan/);
  assert.deepEqual(buttons(last()), ['ao:0', 'ao:1', 'ax:x']);

  await press('ao:0');
  // her answer went back to the model as the next user turn, with the question before it
  const msgs = agentRequests[1].messages;
  assert.equal(msgs.at(-1).content, ASK.options[0]);
  assert.equal(msgs.at(-2).role, 'assistant');
  assert.match(last().text, /O'zgaradi:\n• 11\.12 \(Juma\): Pardayev Ramazon → <b>Rahmatqulov Iskandar<\/b>\n• 13\.12 \(Yakshanba\): Rahmatqulov Iskandar → <b>Pardayev Ramazon<\/b>/);
  assert.deepEqual(buttons(last()), ['ap:a', 'ax:x']);
  const r = await pid('Rahmatqulov Iskandar');
  const p = await pid('Pardayev Ramazon');
  assert.equal(dutyOn(await loadState(), '2026-12-11'), p); // nothing before ✅

  await press('ap:a');
  const st = await loadState();
  assert.equal(dutyOn(st, '2026-12-11'), r);
  assert.equal(dutyOn(st, '2026-12-13'), p);
  assert.equal(dutyOn(st, '2026-12-12'), await pid('Qadamov'));
  assert.deepEqual(await getDay('2026-12-11').then((d) => [d.status, d.pid]), ['approved', r]);
  assert.match(edited().text, /✅ Saqlandi/);
  assert.equal(await getKV(`dialog:${OWNER_ID}`), null);
});

test('typed answer in an open dialog goes to the agent (no parser), plan + rule → saved together', async () => {
  parserOut = { intent: 'stood', person: 'Rahmatqulov', date: '2026-12-11' };
  agentQueue = [ASK, { ...SWAP, rule: "Kimdir birovning o'rniga tursa, ular o'rin almashgan hisoblanadi." }];
  await say('kecha Rahmatqulov turgan ediku');
  parserOut = { intent: 'unknown' }; // would be "not understood" without the dialog
  await say('almashishgan, bundan keyin ham shunaqa');
  assert.equal(agentRequests.length, 2);
  assert.deepEqual(buttons(last()), ['ap:r', 'ap:a', 'ax:x']);
  await press('ap:r');
  const rules = await getKV('rules');
  assert.equal(rules.length, 2);
  assert.match(rules[1].text, /almashgan hisoblanadi/);
  assert.match(edited().text, /Qoida eslab qolindi/);
});

test('a rule said on its own → "eslab qolaymi?" → saved; /qoidalar lists and deletes', async () => {
  parserOut = { intent: 'unknown' };
  agentQueue = [{ mode: 'answer', text: 'Tushundim, eslab qolaman.', rule: "Kim kasal bo'lsa yoki kela olmasa, keyingi kungi navbatchi bilan almashadi." }];
  await say("bundan keyin kim kasal bo'lsa ertangi odam bilan almashadi");
  assert.equal(agentRequests.length, 1);
  assert.match(last().text, /Eslab qolaymi\?/);
  await press('rs:s');
  assert.equal((await getKV('rules')).length, 2);
  await say('/qoidalar');
  assert.match(last().text, /1\. Navbatchilik kunlari surilmaydi[^]*2\. Kim kasal/);
  assert.deepEqual(buttons(last()), ['rd:1', 'rd:2']);
  await press('rd:1');
  assert.deepEqual((await getKV('rules')).map((r) => r.id), [2]);
});

test('the model is down → the old flow still answers', async () => {
  parserOut = { intent: 'stood', person: 'Rahmatqulov', date: '2026-12-11' };
  agentDown = true;
  await say('kecha Rahmatqulov turgan ediku');
  assert.ok(buttons(last()).some((b) => b.startsWith('st:2026-12-11:')));
});

test('a plan naming someone who is not on the list → says so, changes nothing', async () => {
  parserOut = { intent: 'assign', person: 'Toshmatov', date: '2026-12-13' };
  agentQueue = [{ mode: 'plan', text: '13.12 kuni Toshmatov Ali turadi.', actions: [{ op: 'put', date: '13.12', person: 'Toshmatov Ali' }] }];
  await say('ertaga Toshmatovni qoying');
  assert.match(last().text, /bajara olmayman: «Toshmatov Ali» ro'yxatda yo'q/);
  assert.equal(buttons(last()).length, 0);
});

test('"rahmat" in an open dialog closes it without calling the model', async () => {
  parserOut = { intent: 'stood', person: 'Rahmatqulov', date: '2026-12-11' };
  agentQueue = [ASK];
  await say('kecha Rahmatqulov turgan ediku');
  await say('rahmat');
  assert.equal(agentRequests.length, 1);
  assert.equal(await getKV(`dialog:${OWNER_ID}`), null);
});

test('cancel button ends the dialog, nothing changes', async () => {
  parserOut = { intent: 'cant_come', date: '2026-12-13' };
  agentQueue = [{ mode: 'plan', text: "13.12 kuni navbatchi bo'lmaydi.", actions: [{ op: 'empty', date: '13.12' }] }];
  const before = dutyOn(await loadState(), '2026-12-13');
  await say('ertaga navbatchi kasal');
  await press('ax:x');
  assert.equal(dutyOn(await loadState(), '2026-12-13'), before);
  assert.equal(await getKV(`dialog:${OWNER_ID}`), null);
});
