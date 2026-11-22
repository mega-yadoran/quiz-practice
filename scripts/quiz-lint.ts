/// <reference types="node" />
// 作問リンタ。使い方: npm run lint:questions -- <CSV> [<CSV>...] [--allow 除外.json] [--json] [--no-notice]
// 出荷停止の項目が残ると終了コード1、CSVや除外ファイルを読めないと2で終わる。
import fs from 'node:fs';
import { parseQuestionsCsv } from '../shared/csv';
import { loadTokenizer } from './quiz-lint/tokenizer';
import { applyAllowlist, lintQuestion, parseAllowlist, ruleNames, type Finding, type LintResult } from './quiz-lint/rules';

const levelNames = { error: '停止', warning: '警告', notice: '注意' } as const;

// 指示書§9の3列CSV（問題番号,問題文,解答）も読めるよう、見出しだけ読み替える。
function readCsv(file: string): string {
  const csv = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const end = csv.search(/\r?\n/);
  const header = (end < 0 ? csv : csv.slice(0, end)).split(',').map(h => ({ '問題番号': 'id', '解答': 'answer' } as Record<string, string>)[h.trim()] ?? h).join(',');
  return header + (end < 0 ? '' : csv.slice(end));
}

function main(args: string[]): Promise<number> | number {
  const files: string[] = [];
  let allowPath: string | undefined, json = false, notices = true;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow') allowPath = args[++i];
    else if (args[i] === '--json') json = true;
    else if (args[i] === '--no-notice') notices = false;
    else files.push(args[i]);
  }
  if (!files.length) { console.error('使い方: npm run lint:questions -- <CSV> [--allow 除外.json] [--json] [--no-notice]'); return 2; }
  return run(files, allowPath, json, notices);
}

async function run(files: string[], allowPath: string | undefined, json: boolean, notices: boolean): Promise<number> {
  const tokenizer = await loadTokenizer();
  const reports: (LintResult & { file: string; count: number; allowFile?: string })[] = [];
  let failed = false;
  for (const file of files) {
    const { questions, errors } = parseQuestionsCsv(readCsv(file));
    if (errors.length) { console.error(`${file}: CSVを読み込めません\n  ${errors.slice(0, 10).join('\n  ')}`); return 2; }
    // 除外ファイルの既定は CSV と同じ場所の <名前>.lint-allow.json
    const allowFile = allowPath ?? file.replace(/\.csv$/i, '') + '.lint-allow.json';
    let allow = {};
    if (fs.existsSync(allowFile)) {
      const parsed = parseAllowlist(JSON.parse(fs.readFileSync(allowFile, 'utf8')));
      if (parsed.errors.length) { console.error(`${allowFile}: 除外ファイルが不正です\n  ${parsed.errors.join('\n  ')}`); return 2; }
      allow = parsed.allow;
    }
    const findings = questions.flatMap(q => lintQuestion(q, tokenizer)).filter(f => notices || f.level !== 'notice');
    const result = applyAllowlist(findings, allow, new Set(questions.map(q => q.id)));
    reports.push({ file, count: questions.length, allowFile: fs.existsSync(allowFile) ? allowFile : undefined, ...result });
    if (result.findings.some(f => f.level === 'error')) failed = true;
    if (!json) print(file, questions, result);
  }
  if (json) console.log(JSON.stringify(reports, null, 2));
  return failed ? 1 : 0;
}

function print(file: string, questions: { id: string; text: string; reading?: string }[], result: LintResult) {
  const byId = new Map(questions.map(q => [q.id, q]));
  const grouped = new Map<string, Finding[]>();
  for (const f of result.findings) grouped.set(f.id, [...(grouped.get(f.id) ?? []), f]);
  for (const [id, list] of grouped) {
    const q = byId.get(id)!;
    console.log(`\n${id}  ${q.text}`);
    if (list.some(f => f.field === 'reading')) console.log(`  読み上げ用: ${q.reading}`);
    for (const f of list) console.log(`  [${levelNames[f.level]}] ${ruleNames[f.rule]}${f.field === 'reading' ? '（読み上げ用）' : ''}: ${f.message}`);
  }
  const count = (level: Finding['level']) => result.findings.filter(f => f.level === level).length;
  const stopped = new Set(result.findings.filter(f => f.level === 'error').map(f => f.id)).size;
  console.log(`\n${file}: ${questions.length}問／出荷停止 ${stopped}問（${count('error')}件）／警告 ${count('warning')}件／注意 ${count('notice')}件／除外 ${result.allowed.length}件`);
  for (const u of result.unusedAllows) console.log(`  使われていない除外: ${u.id} ${u.rule}`);
}

Promise.resolve(main(process.argv.slice(2))).then(code => { process.exitCode = code; }, err => { console.error(err); process.exitCode = 2; });
