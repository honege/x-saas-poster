function cleanCellText(raw) {
  if (!raw) return "";
  let text = raw.trim();

  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1).trim();
  }

  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    const inner = text.slice(1, -1);
    text = inner.replace(/""/g, '"');
  }

  return text.trim();
}

const tests = [
  { input: '"レジで噛む😇たった一言なのに帰るまで反省してる😂💀"', expected: 'レジで噛む😇たった一言なのに帰るまで反省してる😂💀' },
  { input: '投稿', expected: '投稿' },
  { input: '今日の一言: "あきらめたら試合終了"', expected: '今日の一言: "あきらめたら試合終了"' },
  { input: '""引用付きの文""', expected: '"引用付きの文"' },
  { input: '"hello ""world"""', expected: 'hello "world"' },
  { input: '\uFEFF"BOM付きテスト"', expected: 'BOM付きテスト' },
];

tests.forEach(({ input, expected }, idx) => {
  const result = cleanCellText(input);
  const pass = result === expected;
  console.log(`Test ${idx + 1}: ${pass ? 'PASS' : 'FAIL'} => Result: ${JSON.stringify(result)}`);
});
