import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanCellText,
  isHeaderRow,
  parseStockCsvString,
  KNOWN_CONTENT_HEADER_LABELS,
} from "../src/lib/stockImportService";

test("cleanCellText: cleans quotes, BOM, and restores RFC 4180 quotes without mutating content", () => {
  // 1. Plain text with emoji
  assert.equal(
    cleanCellText("陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇"),
    "陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇"
  );

  // 2. Wrapped in quotes with emoji (real production case)
  assert.equal(
    cleanCellText('"陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇"'),
    "陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇"
  );

  // 3. UTF-8 BOM stripped
  assert.equal(
    cleanCellText('\uFEFF"投稿"'),
    "投稿"
  );
  assert.equal(
    cleanCellText("\uFEFFこんにちは"),
    "こんにちは"
  );

  // 4. RFC 4180 Escaped quotes restored inside wrapped text
  assert.equal(
    cleanCellText('"彼は""失敗は成功のもと""と言った"'),
    '彼は"失敗は成功のもと"と言った'
  );

  // 5. Plain Japanese brackets preserved exactly
  assert.equal(
    cleanCellText('「失敗」じゃなくて「実験」'),
    '「失敗」じゃなくて「実験」'
  );

  // 6. Whitespace trimmed properly
  assert.equal(
    cleanCellText('   "   余白あり   "   '),
    '余白あり'
  );

  // 7. Null, undefined, empty returns empty string
  assert.equal(cleanCellText(null), "");
  assert.equal(cleanCellText(undefined), "");
  assert.equal(cleanCellText(""), "");
  assert.equal(cleanCellText("    "), "");
});

test("isHeaderRow: identifies known header labels and ignores normal post content", () => {
  // Identified headers
  assert.equal(isHeaderRow("投稿"), true);
  assert.equal(isHeaderRow("本文"), true);
  assert.equal(isHeaderRow("content"), true);
  assert.equal(isHeaderRow("Text"), true);
  assert.equal(isHeaderRow("ツイート"), true);
  assert.equal(isHeaderRow("post"), true);
  assert.equal(isHeaderRow("投稿本文"), true);

  // Column B/C headers
  assert.equal(isHeaderRow("colA", "画像URL"), true);
  assert.equal(isHeaderRow("colA", "something", "返信本文"), true);

  // Regular post content starting with similar words is NOT considered header
  assert.equal(isHeaderRow("投稿を毎日続けるコツ"), false);
  assert.equal(isHeaderRow("本文はこちらをご覧ください"), false);
  assert.equal(isHeaderRow("texting friends is fun"), false);
});

test("parseStockCsvString: handles 4-column CSV with header, quotes, and empty lines", () => {
  const csvWithHeader = `投稿,画像URL,返信本文,返信画像URL
"陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇",,"自己返信テスト",
"「失敗」じゃなくて「実験」",https://example.com/a.jpg,,
"彼は""天才""と呼ばれる男",,,

`;

  const result1 = parseStockCsvString(csvWithHeader);
  assert.equal(result1.rows.length, 3);
  // PapaParse with skipEmptyLines: true ignores purely empty lines, so 1 header row is counted as skipped
  assert.equal(result1.skippedEmptyOrHeaderCount, 1);

  assert.deepEqual(result1.rows[0], {
    content: "陰キャなりに😌静かに続けて結果出せたら十分だっしょ😇",
    mediaUrls: null,
    replyContent: "自己返信テスト",
    replyMediaUrls: null,
  });

  assert.deepEqual(result1.rows[1], {
    content: "「失敗」じゃなくて「実験」",
    mediaUrls: "https://example.com/a.jpg",
    replyContent: null,
    replyMediaUrls: null,
  });

  assert.deepEqual(result1.rows[2], {
    content: '彼は"天才"と呼ばれる男',
    mediaUrls: null,
    replyContent: null,
    replyMediaUrls: null,
  });
});

test("parseStockCsvString: handles CSV without header correctly", () => {
  const csvWithoutHeader = `"1行目の投稿",https://example.com/1.png
"2行目の投稿",https://example.com/2.png`;

  const result2 = parseStockCsvString(csvWithoutHeader);
  assert.equal(result2.rows.length, 2);
  assert.equal(result2.skippedEmptyOrHeaderCount, 0);
  assert.equal(result2.rows[0].content, "1行目の投稿");
  assert.equal(result2.rows[1].content, "2行目の投稿");
});

test("parseStockCsvString: handles UTF-8 BOM at start of file", () => {
  const bomCsv = `\uFEFF"投稿",画像
"BOM付き投稿文",`;

  const result3 = parseStockCsvString(bomCsv);
  assert.equal(result3.rows.length, 1);
  assert.equal(result3.skippedEmptyOrHeaderCount, 1); // Header row skipped
  assert.equal(result3.rows[0].content, "BOM付き投稿文");
});
