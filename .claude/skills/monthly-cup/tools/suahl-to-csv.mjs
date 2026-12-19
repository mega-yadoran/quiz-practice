// 大会の公開問題（タグ付けTSV）を取り込み用CSVに変換する。
// 使い方: node suahl-to-csv.mjs <タグ付けTSV> <出力CSV> <config.json>
// config.json: { "collection", "idPrefix", "sourceUrl", "eventLabel", "setNames": {"R1": "1R", ...}, "blocks": {"R1": "1R", "FB": null, ...},
//                "hintFix": {"R3C-21": {"remove": ["座=ざ"], "add": ["..."]}} }
// 本文中の「漢字（かな）」は読み上げで除かれるので、読み指定（readingHints）へ移す。誤抽出は hintFix で直す。
import fs from 'node:fs';

const [tsv, outCsv, configPath] = process.argv.slice(2);
if (!configPath) { console.error('使い方: node suahl-to-csv.mjs <タグ付けTSV> <出力CSV> <config.json>'); process.exit(2); }
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const rows = fs.readFileSync(tsv, 'utf8').replace(/\r/g, '').split('\n').filter(Boolean);
const head = rows.shift().split('\t');
const data = rows.map(l => Object.fromEntries(l.split('\t').map((v, i) => [head[i], v])));
const meText = { o: '正解', xs: '誤答（他の人が正解）', xt: '誤答（スルー）', s: '押さず（他の人が正解）', t: '押さず（スルー）', u: 'この大会では未出題', n: '別ブロックで出題' };
const hintRe = /([\p{Script=Han}々〆ヶ]+)[（(]([ぁ-ゖァ-ヺー・]+)[）)]/gu;
const q = s => /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
const cols = ['id', 'text', 'answer', 'aliases', 'retryAliases', 'collection', 'majorCategory', 'minorCategory', 'reading', 'readingHints', 'category', 'source', 'note'];
const lines = [cols.join(',')];
for (const d of data) {
  const [set, no] = d.key.split('-');
  const hints = [];
  for (const m of d.text.matchAll(hintRe)) { const h = `${m[1]}=${m[2].replace(/・/g, '')}`; if (!hints.includes(h)) hints.push(h); }
  const fix = config.hintFix?.[d.key] ?? {};
  for (const r of fix.remove ?? []) { const i = hints.indexOf(r); if (i < 0) throw new Error(`読み指定が見つかりません: ${d.key} ${r}`); hints.splice(i, 1); }
  hints.push(...(fix.add ?? []));
  const block = config.blocks?.[set];
  const ev = block ? `${config.eventLabel}${block}: ${meText[d.me] ?? d.me}` : `${config.eventLabel}では未使用のセット`;
  const rec = {
    id: `${config.idPrefix}-${set.toLowerCase()}-${no}`, text: d.text, answer: d.answer, aliases: d.aliases, retryAliases: '',
    collection: config.collection, majorCategory: d.major, minorCategory: d.minor, reading: '', readingHints: hints.join('|'), category: '',
    source: `${config.collection} ${config.setNames?.[set] ?? set} 第${Number(no)}問 ${config.sourceUrl}`,
    note: [`全体正解率: ${d.rate === '' ? '記録なし' : d.rate + '%'}`, ev].join('\n'),
  };
  lines.push(cols.map(c => q(rec[c])).join(','));
}
fs.writeFileSync(outCsv, '﻿' + lines.join('\r\n') + '\r\n');
console.log(`${data.length}問を書き出しました: ${outCsv}`);
