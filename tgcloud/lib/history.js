// Who actually was on duty before the bot started (xlsx Sheet1 + E'zoza's posts in the group export).
// 28.11: Mustafoyev stood in for Li Aleksandr, so Li still owes this round and Mustafoyev is done.
// 03.12: per the list (Maxmudov Umirbek); the export mentions an unnamed colleague swapping with him.
// 04.12: Mirvositov was announced but had left the job — Muxiddinov stood in (export of 07.12).
// Export of 12.12: E'zoza keeps FIXED list dates ("hamma o'zini kunida"), see schedule.js simulate().

/** People who left before the bot started: name → date they were taken off the list. */
export const LEFT = [
  ["Mirvositov Fayzulloh Mirjalolovich", "2026-12-04"],
];

export const HISTORY = [
  ["2026-11-04", "Abdullajonov Asomiddin Aziz o'g'li"],
  ["2026-11-05", "Abdullayev Hasanbek"],
  ["2026-11-06", "Abdurahimov Muhammadqodir Abdumalik o'g'li"],
  ["2026-11-07", "Abdurahimov Sarvar Avaz o'g'li"],
  ["2026-11-08", "Abidjanov Ibrohimjon Abdug'anni o‘g‘li"],
  ["2026-11-09", "Alijonov Jaloliddin Muhsinjon o'g'li"],
  ["2026-11-10", "Arabbayev Nursultan Jasur og'li"],
  ["2026-11-11", "Arslonov Og’abek Akram og'li"],
  ["2026-11-12", "Begaliyev Behzod Shuhratovich"],
  ["2026-11-13", "Fayzullayev Ibrohim Abdusharif og'li"],
  ["2026-11-14", "Hamroyev Behzod Niyoz og'li"],
  ["2026-11-15", "Ibodullayev Asadbek Otabek og'li"],
  ["2026-11-16", "Imoddinov Husniddin Sanjar o'g'li"],
  ["2026-11-17", "Inogamov Daminjon Sherzodovich"],
  ["2026-11-18", "Islomov Karim"],
  ["2026-11-19", "Ismoilov Sirojiddin Rasuljon o'g'li"],
  ["2026-11-20", "Jenisbekov Maqsat Aybek o'g'li"],
  ["2026-11-21", "Jo’rabekov Doniyor Dilmurod o'g'li"],
  ["2026-11-22", "Jo’rabekov Elshod Dilshod o'g'li"],
  ["2026-11-23", "Kadirbayev Salamat Rashid uli"],
  ["2026-11-24", "Karimov Abdusamad Abduraim o'g'li"],
  ["2026-11-25", "Kamolxo’jayev Murodxon Usmon og'li"],
  ["2026-11-26", "Karimov Kamron Qahramon o'g'li"],
  ["2026-11-27", "Kadirov Timur Alijanovich"],
  ["2026-11-28", "Mustafoyev Behro’z Dilshod o'g'li"],
  ["2026-11-29", "Majamolov Yoqubjon Masaitzoda"],
  ["2026-11-30", "Mamajonov Elmurod Dilshod o'g'li"],
  ["2026-12-01", "Kim Vladislav"],
  ["2026-12-02", "Mahmudov Amal Dilshodovich"],
  ["2026-12-03", "Maxmudov Umirbek Ulug'bek o'g'li"],
  ["2026-12-04", "Muxiddinov Baxodir Zafar o'g'li"],
  ["2026-12-05", "Li Aleksandr"],
  // 06.12: Nabiyev was announced (on Muxiddinov's day) but did not come — nobody stood
  ["2026-12-06", null],
  // 07.12 (Nabiyev's day): "navbatchini topib bo'lmadi" — Ismoilov stood in
  ["2026-12-07", "Ismoilov Sirojiddin Rasuljon o'g'li"],
  // 08–11.12: everyone on their own list day ("Navbatchilik kunlari surilmagan. Hamma o'zini kunida bo'ladi.")
  ["2026-12-08", "Normatov A’zamjon Azimjon o'g'li"],
  ["2026-12-09", "Nuruddinov Shaxobiddin Najmiddinovich"],
  ["2026-12-10", "Omonov Abbosbek Almat o'g'li"],
  ["2026-12-11", "Pardayev Ramazon Suvon o'g'li"],
  // E'zoza, 10.12: "Nabiyev Farrux 30-dekabr navbatchi bo'ladi"
  ["2026-12-30", "Nabiyev Farrux Ruslanovich"],
];
