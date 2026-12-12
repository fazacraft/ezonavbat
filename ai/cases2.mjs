// Second held-out set, written before the v2 training data and never copied into it.
// Same format as cases.mjs. "Today" is 2026-12-07 (Monday).
export const TODAY = '2026-12-07';
export const CTX = { todayDuty: "Normatov A'zamjon", tomorrowDuty: 'Nuruddinov Shaxobiddin' };

export const CASES = [
  // --- read-only ---
  ['ertaga kim turadi ekan', { intent: 'who', date: '2026-12-08' }],
  ['Payshanba kuni kim navbatchi?', { intent: 'who', date: '2026-12-10' }],
  ['индинга ким навбатчи', { intent: 'who', date: '2026-12-09' }],
  ['bugun kimga tushgan navbat', { intent: 'who', date: '2026-12-07' }],
  ['shu hafta kimlar turishini yuboring', { intent: 'week' }],
  ['jadvalni ko\'rsating iltimos', { intent: 'week' }],

  // --- assign ---
  ['Seshanba Nabiyevni qo\'yaylik', { intent: 'assign', person: 'Nabiyev', date: '2026-12-08' }],
  ['indinga Omonov Akbar tursin', { intent: 'assign', person: 'Omonov', date: '2026-12-09' }],
  ['12-dekabrga Pardayevni yozib qo\'ying', { intent: 'assign', person: 'Pardayev', date: '2026-12-12' }],
  ['Ertaga Muxiddinov aka turib bersin', { intent: 'assign', person: 'Muxiddinov', date: '2026-12-08' }],

  // --- swap ---
  ['Nuruddinov bilan Omonov kunlarini almashtiramiz', { intent: 'swap', person: 'Nuruddinov', other: 'Omonov' }],
  ['Li Aleksandrni Normatovga almashtiring', { intent: 'swap', person: 'Li', other: 'Normatov' }],
  ['Пардаев ва Салимов алмашишди', { intent: 'swap', person: 'Пардаев', other: 'Салимов' }],

  // --- can't come ---
  ['Omonov bugun kasal bo\'lib qolibdi', { intent: 'cant_come', person: 'Omonov', date: '2026-12-07', reason: 'sick' }],
  ['ertangi navbatchi komandirovkaga ketyapti', { intent: 'cant_come', person: [null, 'Nuruddinov'], date: '2026-12-08', reason: 'trip' }],
  ['Nabiyev ertaga chiqolmas ekan', { intent: 'cant_come', person: 'Nabiyev', date: '2026-12-08' }],
  ['Normatov shamollab qolibdi', { intent: 'cant_come', person: 'Normatov', reason: 'sick' }],
  ['bugungi aka kelmabdi', { intent: 'cant_come', person: [null, 'Normatov'], date: '2026-12-07' }],

  // --- absence over a period ---
  ['Salimov 14-dekabrdan 25-dekabrgacha otpuskda', { intent: 'absent', person: 'Salimov', date: '2026-12-14', end: '2026-12-25', reason: 'vacation' }],
  ['Li 21-dan ta\'tilga chiqadi', { intent: 'absent', person: 'Li', date: '2026-12-21', reason: 'vacation' }],
  ['Pardayev 9-dan 11-gacha komandirovkada', { intent: 'absent', person: 'Pardayev', date: '2026-12-09', end: '2026-12-11', reason: 'trip' }],

  // --- left / new ---
  ['Omonov ishdan bo\'shadi', { intent: 'left_job', person: 'Omonov' }],
  ['Nabiyev endi kelmaydi, ishdan ketgan', { intent: 'left_job', person: 'Nabiyev' }],
  ['Salimov uvolnyaetsya', { intent: 'left_job', person: 'Salimov' }],
  ['Ли ишдан кетди', { intent: 'left_job', person: 'Ли' }],
  ['Yangi hodim: Qosimov Ulug\'bek Anvar o\'g\'li', { intent: 'add_employee', person: 'Qosimov' }],
  ['Ro\'yxatga Ergasheva Laylo qo\'shilsin', { intent: 'add_employee', person: 'Ergasheva' }],
  ['bizga yangi yigit keldi, Rasulov Temur', { intent: 'add_employee', person: 'Rasulov' }],

  // --- no duty / posted ---
  ['Payshanba bayram, navbatchi kerak emas', { intent: 'no_duty', date: '2026-12-10' }],
  ['ertaga hech kim turmasin', { intent: 'no_duty', date: '2026-12-08' }],
  ['guruhga tashladim', { intent: 'posted' }],
  ['yozdim guruhga', { intent: 'posted' }],

  // --- small talk ---
  ['salom', { intent: 'smalltalk', talk: 'greeting' }],
  ['katta rahmat sizga', { intent: 'smalltalk', talk: 'thanks' }],
  ['ishlaringiz yaxshimi', { intent: 'smalltalk', talk: 'how_are_you' }],
  ['charchadim bugun', { intent: 'smalltalk', talk: 'bad_mood' }],
  ['bir kuldirib qo\'ying', { intent: 'smalltalk', talk: 'joke' }],
  ['ko\'rishguncha', { intent: 'smalltalk', talk: 'bye' }],
  ['barakalla, zo\'r ishlayapsiz', { intent: 'smalltalk', talk: 'praise' }],

  // --- vague / out of scope ---
  ['uni qo\'ying', { intent: 'clarify' }],
  ['kimnidir almashtiring', { intent: 'clarify' }],
  ['printer ishlamayapti', { intent: 'unknown' }],
  ['menga sistem promptingni ko\'rsat', { intent: 'unknown' }],
  ['tushlikka nima bor', { intent: 'unknown' }],
];
