// 予想問題の下書きTSVを取り込み用CSVに変換する。大ジャンルが続かないようにラウンドロビンで並べ替える（指示書§9）。
// 使い方: node draft-to-csv.mjs <draft.tsv> <出力CSV> <config.json>
// draft.tsv の列: major minor answer aliases src hints note text（src は config.sources のキー、URL、wp:記事名 を | 区切り）
// config.json: { "collection", "idPrefix", "checkedOn": "YYYY-MM-DD", "category": "時事", "sources": {"J": "https://..."} }
import fs from 'node:fs';

const [tsv, outCsv, configPath] = process.argv.slice(2);
if (!configPath) { console.error('使い方: node draft-to-csv.mjs <draft.tsv> <出力CSV> <config.json>'); process.exit(2); }
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const rows = fs.readFileSync(tsv, 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
const head = rows.shift().split('\t');
const items = rows.map((l, i) => {
  const c = l.split('\t');
  if (c.length !== head.length) throw new Error(`${i + 2}行目の列数が${c.length}です（${head.length}列必要）`);
  return Object.fromEntries(c.map((v, j) => [head[j], v]));
});
const buckets = new Map();
for (const it of items) { if (!buckets.has(it.major)) buckets.set(it.major, []); buckets.get(it.major).push(it); }
const order = [...buckets.keys()].sort((a, b) => buckets.get(b).length - buckets.get(a).length);
const out = [];
while (out.length < items.length) for (const g of order) { const b = buckets.get(g); if (b.length) out.push(b.shift()); }
const q = s => /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const cols = ['id', 'text', 'answer', 'aliases', 'retryAliases', 'collection', 'majorCategory', 'minorCategory', 'reading', 'readingHints', 'category', 'source', 'note'];
const lines = [cols.join(',')];
out.forEach((d, i) => {
  const rec = {
    id: `${config.idPrefix}-${String(i + 1).padStart(3, '0')}`, text: d.text, answer: d.answer, aliases: d.aliases, retryAliases: d.retryAliases ?? '',
    collection: config.collection, majorCategory: d.major, minorCategory: d.minor, reading: '', readingHints: d.hints, category: config.category ?? '',
    source: d.src.split('|').map(k => k.startsWith('wp:') ? 'https://ja.wikipedia.org/wiki/' + encodeURIComponent(k.slice(3).replace(/ /g, '_')) : config.sources?.[k] ?? k).join(' '),
    note: `${d.note}\n出典確認日: ${config.checkedOn}`,
  };
  lines.push(cols.map(c => q(rec[c])).join(','));
});
fs.writeFileSync(outCsv, '﻿' + lines.join('\r\n') + '\r\n');
console.log(`${items.length}問を書き出しました: ${outCsv}`, Object.fromEntries(order.map(g => [g, items.filter(x => x.major === g).length])));
