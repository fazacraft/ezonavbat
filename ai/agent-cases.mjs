// Hand-written checks for the dialog agent on the real list (DB snapshot of 2026-12-12, today = 12.12).
// Not from the generator's templates: they test whether the model learned the meaning, not the phrasing.
// Table: 07.12 Ismoilov, 08 Normatov, 09 Nuruddinov, 10 Omonov, 11 Pardayev (all announced), 12 Qadamov (today),
// 13 Rahmatqulov, 14 Rahmatullayev, 15 Rasulov Ravshanjon, 16 Rasulov Shoxruxjon, 17 Ravshanov, 18 Roytman,
// 19 Sadriddinov, 20 Sa'dullayev, 21 Salimov.
//
// turns: earlier conversation (user text, then the assistant JSON the bot stored); expect: what must hold.

const FIXED = "Navbatchilik kunlari surilmaydi: hamma ro'yxatdagi o'z kunida turadi. Faqat o'rin almashganlar mustasno.";
const SWAP_RULE = "Kimdir birovning o'rniga tursa, ular o'rin almashgan hisoblanadi: kelmagan odam o'rniga turganning kunida turadi.";
const SICK_NEXT = "Kim kasal bo'lsa yoki kela olmasa, keyingi kungi navbatchi bilan almashadi.";

const ASK_R = JSON.stringify({ mode: 'ask', text: "11.12 kuni jadvalda Pardayev Ramazon edi, Rahmatqulov Iskandarning o'z kuni — 13.12. Ular almashishganmi?", options: ['Almashishgan — Pardayev Ramazon 13.12 da turadi', "Faqat o'rniga turgan — Pardayev Ramazon keyingi bo'sh kunda, Rahmatqulov Iskandar 13.12 da ham turadi"] });

export const CASES = [
  { text: 'kecha Rahmatqulov turgan ediku', rules: [FIXED], expect: { mode: 'ask', options: 2 } },
  { turns: ['kecha Rahmatqulov turgan ediku', ASK_R], text: 'ha, ular almashishgan', rules: [FIXED],
    expect: { mode: 'plan', actions: [['swap', '11.12', '13.12']] } },
  { turns: ['kecha Rahmatqulov turgan ediku', ASK_R], text: "yo'q, shunchaki o'rniga turib bergan", rules: [FIXED],
    expect: { mode: 'plan', actions: [['put', '11.12', 'Rahmatqulov']] } },
  { turns: ['kecha Rahmatqulov turgan ediku', ASK_R], text: 'kerak emas, keyin o\'zim qarayman', rules: [FIXED], expect: { mode: 'answer' } },
  { text: "bugun Qadamov kelolmadi, o'rniga Rahmatullayev turibdi", rules: [FIXED], expect: { mode: 'ask', options: 2 } },
  { text: "bugun Qadamov kelolmadi, o'rniga Rahmatullayev turibdi", rules: [FIXED, SWAP_RULE], expect: { mode: 'plan', actions: [['swap', '12.12', '14.12']] } },
  { text: 'Ravshanjon seshanba kuni kela olmaydi', rules: [FIXED], expect: { mode: 'ask', options: 3 } },
  { text: 'Ravshanjon seshanba kuni kela olmaydi', rules: [FIXED, SICK_NEXT], expect: { mode: 'plan', actions: [['swap', '15.12', '16.12']] } },
  { text: 'эртага Раҳматқулов касал бўлиб қолибди', rules: [FIXED], expect: { mode: 'ask', options: 3 } },
  { text: 'Roytman 18-dan 25-gacha komandirovkaga ketadi', rules: [FIXED], expect: { mode: 'plan', actions: [['absent', '18.12', 'Roytman', '25.12']] } },
  { text: "Salimov Ilhomjon ishdan bo'shab ketdi", rules: [FIXED], expect: { mode: 'plan', actions: [['remove', null, 'Salimov']] } },
  { text: "yangi xodim keldi, Toshpo'latov Sardor, ro'yxatga qo'shib qo'ying", rules: [FIXED], expect: { mode: 'plan', actions: [['add', null, "Toshpo'latov Sardor"]] } },
  { text: 'ertaga kim turadi?', rules: [FIXED], expect: { mode: 'answer', text: /Rahmatqulov/ } },
  { text: 'juma kuni kim turgan edi', rules: [FIXED], expect: { mode: 'answer', text: /Pardayev/ } },
  { text: 'Sadriddinov qachon turadi?', rules: [FIXED], expect: { mode: 'answer', text: /19\.12/ } },
  { text: "bundan keyin kim kasal bo'lsa ertangi odam bilan almashadi", rules: [FIXED], expect: { mode: 'answer', rule: true } },
  { text: 'eslab qoling: o\'rniga turgan odam o\'z kunida ham turadi', rules: [FIXED], expect: { mode: 'answer', rule: true } },
  { text: "16 bilan 18-ni almashtiring", rules: [FIXED], expect: { mode: 'plan', actions: [['swap', '16.12', '18.12']] } },
  { text: '25-dekabr bayram, navbatchi bo\'lmaydi', rules: [FIXED], expect: { mode: 'plan', actions: [['empty', '25.12']] } },
  { text: 'Rasulov kasal ekan', rules: [FIXED], expect: { mode: 'ask', options: 2, which: true } },
  { text: 'Rahmatqulovni 20-ga qo\'ying', rules: [FIXED], expect: { mode: 'ask', options: 2 } },
  { text: 'Rahmatqulovni 20-ga qo\'ying', rules: [FIXED, SWAP_RULE], expect: { mode: 'plan', actions: [['swap', '20.12', '13.12']] } },
  { text: 'bugun Qadamov turibdi', rules: [FIXED], expect: { mode: 'answer' } },
  { text: 'Ravshanov bilan Roytmanni almashtiring', rules: [FIXED], expect: { mode: 'plan', actions: [['swap', '17.12', '18.12']] } },
];
