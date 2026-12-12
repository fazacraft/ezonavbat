import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  initialState, migrateState, dutyOn, addDays, parseDate, parseRange, todayISO, swapDates, putOn,
  defer, emptyDay, emptyAndDefer, removePerson, restorePerson, addPerson, nextDateOf, waiting,
  roundProgress, freeze, findPerson, fmtDay, ownerOn, shiftFrom,
} from '../tgcloud/lib/schedule.js';
import { ROSTER } from '../tgcloud/lib/roster.js';

beforeEach(() => { Date.now = () => Date.parse('2026-12-12T09:00:00+05:00'); });

const name = (s, d) => {
  const p = dutyOn(s, d);
  return p == null ? null : s.people[p];
};
const pidOf = (s, prefix) => s.people.findIndex((n) => n.startsWith(prefix));
const days = (s, from, n) => Array.from({ length: n }, (_, k) => name(s, addDays(from, k)));
const first = (arr) => arr.map((n) => (n == null ? null : n.split(' ')[0]));
const T = '2026-12-13'; // "tomorrow" in these tests

test('roster: 82 people', () => {
  assert.equal(ROSTER.length, 82);
});

test("past = what really happened (E'zoza's posts), incl. 28.11 Mustafoyev for Li", () => {
  const s = initialState();
  const real = {
    '2026-11-06': 'Abdurahimov Muhammadqodir', '2026-11-07': 'Abdurahimov Sarvar',
    '2026-11-08': 'Abidjanov Ibrohimjon', '2026-11-14': 'Hamroyev Behzod',
    '2026-11-20': 'Jenisbekov Maqsat', '2026-11-23': 'Kadirbayev Salamat',
    '2026-11-24': 'Karimov Abdusamad', '2026-11-25': 'Kamolxo’jayev Murodxon',
    '2026-11-26': 'Karimov Kamron', '2026-11-27': 'Kadirov Timur', '2026-11-28': 'Mustafoyev',
    '2026-11-29': 'Majamolov Yoqubjon', '2026-11-30': 'Mamajonov Elmurod', '2026-12-01': 'Kim Vladislav',
    '2026-12-02': 'Mahmudov Amal', '2026-12-04': 'Muxiddinov Baxodir', '2026-12-05': 'Li Aleksandr',
    '2026-12-07': 'Ismoilov Sirojiddin', '2026-12-08': 'Normatov', '2026-12-09': 'Nuruddinov',
    '2026-12-10': 'Omonov', '2026-12-11': 'Pardayev',
  };
  for (const [d, n] of Object.entries(real)) assert.ok(name(s, d).startsWith(n), `${d}: ${name(s, d)} != ${n}`);
  assert.equal(name(s, '2026-12-06'), null); // Nabiyev announced but did not come
});

test("calendar rule: everyone keeps the list date (12.12 Qadamov), Nabiyev on 30.12, its owner at the round's end", () => {
  const s = initialState();
  assert.deepEqual(first(days(s, '2026-12-12', 4)), ['Qadamov', 'Rahmatqulov', 'Rahmatullayev', 'Rasulov']);
  assert.ok(name(s, '2026-12-30').startsWith('Nabiyev'));
  assert.equal(nextDateOf(s, pidOf(s, 'Mirvositov'), '2026-12-04'), null);
  const vox = pidOf(s, 'Voxidov');
  assert.deepEqual(waiting(s, '2026-12-31'), [vox]);
  assert.equal(nextDateOf(s, vox, '2026-12-31', 60), '2027-01-25');
});

test('round: every list day once, owed people after the last list day, then over from the top', () => {
  const s = initialState();
  assert.ok(name(s, '2027-01-24').startsWith('Abdusattarov')); // last list day (82nd)
  assert.ok(name(s, '2027-01-25').startsWith('Voxidov')); // owed
  assert.ok(name(s, '2027-01-26').startsWith('Abdullajonov')); // new round — without Mirvositov
  const seen = new Map();
  for (let d = '2026-11-04'; d <= '2027-01-25'; d = addDays(d, 1)) seen.set(dutyOn(s, d), (seen.get(dutyOn(s, d)) || 0) + 1);
  seen.delete(null);
  assert.equal(seen.size, 81);
  assert.equal(dutyOn(s, '2026-11-03'), null);
  // next round has 81 fixed days
  assert.ok(name(s, addDays('2027-01-26', 80)).startsWith('Abdusattarov'));
});

test("sick (defer): tomorrow's person stands in, the sick one takes their day — nobody else moves", () => {
  const s = initialState();
  const sick = dutyOn(s, T);
  const before = days(s, T, 6);
  assert.equal(defer(s, T), sick);
  const after = days(s, T, 6);
  assert.equal(after[0], before[1]);
  assert.equal(after[1], before[0]);
  assert.deepEqual(after.slice(2), before.slice(2));
});

test('changes never rewrite the past', () => {
  const s = initialState();
  freeze(s, T);
  const past = days(s, '2026-11-04', 38);
  defer(s, addDays(T, 1));
  removePerson(s, pidOf(s, 'Qadamov'), addDays(T, 1));
  emptyDay(s, addDays(T, 2));
  assert.deepEqual(days(s, '2026-11-04', 38), past);
});

test('swapDates: both dates change, the rest stays', () => {
  const s = initialState();
  const before = days(s, T, 20);
  swapDates(s, T, addDays(T, 7));
  const after = days(s, T, 20);
  assert.equal(after[0], before[7]);
  assert.equal(after[7], before[0]);
  after.forEach((n, i) => { if (i !== 0 && i !== 7) assert.equal(n, before[i]); });
});

test('/almashtir with someone far ahead: swapped person is not picked before their new date', () => {
  const s = initialState();
  const a = dutyOn(s, T);
  const far = addDays(T, 30);
  const b = dutyOn(s, far);
  swapDates(s, T, far);
  for (let k = 1; k < 30; k++) assert.notEqual(dutyOn(s, addDays(T, k)), a);
  assert.equal(dutyOn(s, far), a);
  assert.equal(dutyOn(s, T), b);
});

test("putOn someone from later (only this day): the planned person owes, the stand-in keeps their own day", () => {
  const s = initialState();
  const later = dutyOn(s, addDays(T, 3));
  const planned = dutyOn(s, T);
  const before = days(s, T, 6);
  putOn(s, T, later);
  const after = days(s, T, 6);
  assert.equal(after[0], s.people[later]);
  assert.deepEqual(after.slice(1), before.slice(1)); // nobody moves; the volunteer still has their own day
  assert.deepEqual(waiting(s, addDays(T, 1)), [planned]);
});

test('emptyDay / emptyAndDefer: nobody that day, the planned person owes; nobody else moves', () => {
  for (const fn of [emptyDay, emptyAndDefer]) {
    const s = initialState();
    const p = dutyOn(s, T);
    const before = days(s, T, 5);
    fn(s, T);
    assert.deepEqual(days(s, T, 5), [null, ...before.slice(1)]);
    assert.deepEqual(waiting(s, addDays(T, 1)), [p]);
  }
});

test('removePerson (left the job): their day becomes a gap filled by someone who owes, else nobody', () => {
  const s = initialState();
  const gone = dutyOn(s, addDays(T, 2));
  const before = days(s, T, 6);
  removePerson(s, gone, T);
  let after = days(s, T, 6);
  assert.equal(after[2], null);
  assert.deepEqual([...after.slice(0, 2), ...after.slice(3)], [...before.slice(0, 2), ...before.slice(3)]);
  assert.equal(nextDateOf(s, gone, T), null);
  // someone who owes fills the gap
  emptyDay(s, T);
  after = days(s, T, 6);
  assert.equal(after[2], before[0]);
  restorePerson(s, gone);
});

test('addPerson: an extra day at the end of the current round', () => {
  const s = initialState();
  const pid = addPerson(s, 'Yangi Xodim Testovich', T);
  assert.equal(nextDateOf(s, pid, T, 60), '2027-01-26'); // after the list days and Voxidov
  assert.ok(name(s, '2027-01-27').startsWith('Abdullajonov'));
});

test('absence: their days are gaps (owed), they stand in the first gap after coming back', () => {
  const s = initialState();
  const d = addDays(T, 2);
  const pid = dutyOn(s, d);
  const before = days(s, d, 6);
  s.absences.push({ pid, from: d, to: addDays(d, 2), reason: 't' });
  const after = days(s, d, 6);
  assert.equal(after[0], null);
  assert.deepEqual(after.slice(1), before.slice(1)); // nobody else moves
  assert.deepEqual(waiting(s, addDays(d, 3)), [pid]);
});

test('migrateState keeps settings, rebuilds rotation', () => {
  const m = migrateState({ v: 1, anchors: [], groupId: -5, templates: { morning: '{ism}!' } });
  assert.equal(m.v, 2);
  assert.equal(m.groupId, -5);
  assert.equal(m.templates.morning, '{ism}!');
  assert.ok(name(m, T).startsWith('Rahmatqulov'));
});

test('dates: Tashkent today, parsing', () => {
  assert.equal(todayISO(Date.parse('2026-12-04T19:30:00Z')), '2026-12-05');
  assert.equal(todayISO(Date.parse('2026-12-04T18:59:00Z')), '2026-12-04');
  const t = '2026-12-04';
  assert.equal(parseDate('bugun', t), t);
  assert.equal(parseDate('ertaga', t), '2026-12-05');
  assert.equal(parseDate('5.12', t), '2026-12-05');
  assert.equal(parseDate('05/01', t), '2027-01-05');
  assert.equal(parseDate('30.11.2026', t), '2026-11-30');
  assert.equal(parseDate('31.02', t), null);
  assert.deepEqual(parseRange('10.12-24.12', t), { from: '2026-12-10', to: '2026-12-24' });
  assert.deepEqual(parseRange('28.12 - 03.01', t), { from: '2026-12-28', to: '2027-01-03' });
  assert.equal(parseRange('24.12-10.12', t), null);
  assert.equal(fmtDay('2026-12-04'), '04.12 (Juma)');
});

test('roundProgress', () => {
  const s = initialState();
  assert.deepEqual(roundProgress(s, T), { done: 37, total: 81 });
});

test('findPerson: apostrophes, x/h, cyrillic, ambiguity', () => {
  const s = initialState();
  const d = '2026-12-04';
  const one = (q) => {
    const r = findPerson(s, q, d);
    assert.equal(r.length, 1, `${q} → ${r.map((p) => s.people[p])}`);
    return s.people[r[0]];
  };
  assert.ok(one('Fozilov').startsWith('Fozilov Fazliddin'));
  assert.ok(one('imoddinov husniddin').startsWith('Imoddinov'));
  assert.ok(one('Kamolxojayev').startsWith('Kamolxo’jayev'));
  assert.ok(one('Муродов').startsWith('Murodov Baxrom'));
  assert.ok(findPerson(s, 'Karimov', d).length >= 4);
  assert.equal(one('Karimov Bilol'), "Karimov Bilol Bahodir o'g'li");
  assert.deepEqual(findPerson(s, 'zzzz', d), []);
});

test('ownerOn: whose fixed day it is, even when someone else stands', () => {
  const s = initialState();
  putOn(s, T, pidOf(s, 'Fozilov'));
  assert.ok(name(s, T).startsWith('Fozilov'));
  assert.ok(s.people[ownerOn(s, T)].startsWith('Rahmatqulov'));
});

test('shiftFrom: that day empty, the rest of the round one day later (the agent\'s "hamma surilgan")', () => {
  const s = initialState();
  const before = days(s, T, 5);
  shiftFrom(s, T);
  assert.equal(name(s, T), null);
  assert.deepEqual(days(s, addDays(T, 1), 4), before.slice(0, 4));
  assert.ok(name(s, '2026-12-12').startsWith('Qadamov')); // earlier days stay
});
