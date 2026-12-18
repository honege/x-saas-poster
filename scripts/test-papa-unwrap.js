const Papa = require('papaparse');

const samples = [
  '投稿\n"レジで噛む😇たった一言なのに帰るまで反省してる😂💀"',
  '投稿\n"""レジで噛む😇たった一言なのに帰るまで反省してる😂💀"""',
  '投稿\n""レジで噛む😇たった一言なのに帰るまで反省してる😂💀""',
  '投稿\n"\"レジで噛む😇たった一言なのに帰るまで反省してる😂💀\""',
];

samples.forEach((s, idx) => {
  const res = Papa.parse(s, { skipEmptyLines: true });
  console.log(`Sample ${idx + 1}:`, res.data);
});
