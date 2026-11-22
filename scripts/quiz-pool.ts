/// <reference types="node" />
// 答え候補の選定ツール。使い方は docs/QUESTION_AUTHORING.md「答えの選び方」を参照。
//   npm run quiz:pool -- index <CSV> --source <名前>      手元の問題集から答え・ジャンルだけを登録
//   npm run quiz:pool -- calibrate                         登録済みの答えの閲覧数から難易度の目安を作る
//   npm run quiz:pool -- genres [語]                       ジャンル一覧（語を含むものだけ）
//   npm run quiz:pool -- examples <大ジャンル> [小ジャンル] [--n 20] [--level standard]   粒度の見本（答えだけ）
//   npm run quiz:pool -- check <候補.json> [--level standard] [--n 10] [--exclude <CSV>...]  候補の除外・難易度判定・選定
//   npm run quiz:pool -- facts <記事名>... [--chars 6000] [--grep 語,語]   作問・事実確認用にWikipediaの本文を表示（--grep で要約と該当段落だけ）
import fs from 'node:fs';
import path from 'node:path';
import { parseQuestionsCsv } from '../shared/csv';
import genres from './quiz-pool/genres.json';
import { answerKey, bandOf, buildIndex, checkCandidates, levelNames, levelOf, localReasons, mergeIndex, selectDiverse, type Candidate, type IndexEntry, type Level, type Thresholds } from './quiz-pool/pool';
import { articleTexts, dataDir, lookupAnswers, viewsPeriod, wikiStats } from './quiz-pool/wiki';

const indexFile = path.join(dataDir, 'answer-index.json');
const calibrationFile = path.join(dataDir, 'calibration.json');
const genreMap = genres as Record<string, string[]>;
const levels: Level[] = ['easy', 'standard', 'hard'];

const readJson = <T>(file: string, fallback: T): T => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as T : fallback;
const writeJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 1)); };
const readQuestions = (file: string) => {
  const { questions, errors } = parseQuestionsCsv(fs.readFileSync(file, 'utf8'));
  if (errors.length) throw new Error(`${file}: ${errors.slice(0, 3).join(' / ')}`);
  return questions;
};
function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
}
function options(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let v = option(args, name); v !== undefined; v = option(args, name)) out.push(v);
  return out;
}
function levelOption(args: string[]): Level | undefined {
  const v = option(args, '--level');
  if (v && !levels.includes(v as Level)) throw new Error(`--level は ${levels.join(' / ')} のどれかです`);
  return v as Level | undefined;
}
function csvFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => d.isDirectory() ? csvFiles(path.join(dir, d.name)) : d.name.endsWith('.csv') ? [path.join(dir, d.name)] : []);
}

async function main(args: string[]): Promise<void> {
  const command = args.shift();
  const index = readJson<IndexEntry[]>(indexFile, []);

  if (command === 'index') {
    const source = option(args, '--source');
    const file = args[0];
    if (!file || !source) throw new Error('index <CSV> --source <名前> の形で指定してください');
    const added = buildIndex(readQuestions(file), source);
    const unknown = added.filter(e => !genreMap[e.major]?.includes(e.minor));
    writeJson(indexFile, mergeIndex(index, added, source));
    console.log(`${source}: ${added.length}件の答えを登録しました（${indexFile}）`);
    if (unknown.length) console.log(`ジャンル一覧にない分類 ${unknown.length}件: ${[...new Set(unknown.map(e => `${e.major}／${e.minor}`))].slice(0, 10).join('、')}`);
    return;
  }

  if (command === 'calibrate') {
    if (!index.length) throw new Error('先に index で問題集を登録してください');
    const sources = options(args, '--source');
    const entries = sources.length ? index.filter(e => sources.includes(e.source)) : index;
    const wiki = await lookupAnswers(entries);
    const views: Record<string, number> = {};
    const byMajor: Record<string, number[]> = {};
    entries.forEach((e, i) => {
      const v = wiki[i].monthlyViews;
      if (v == null) return;
      views[answerKey(e.answer)] = v;
      (byMajor[e.major] ??= []).push(v);
    });
    const all = Object.values(byMajor).flat();
    const t: Thresholds & { views: Record<string, number> } = {
      overall: bandOf(all), byMajor: Object.fromEntries(Object.entries(byMajor).map(([k, v]) => [k, bandOf(v)])),
      sampleSize: all.length, period: viewsPeriod(), views,
      samples: Object.fromEntries(Object.entries(byMajor).map(([k, v]) => [k, [...v].sort((a, b) => a - b)])),
    };
    writeJson(calibrationFile, t);
    console.log(`閲覧数を測れた答え ${all.length}/${entries.length}件（記事なし ${wiki.filter(w => !w.title).length}件、曖昧さ回避 ${wiki.filter(w => w.disambiguation).length}件）`);
    console.log('大ジャンル\t件数\t25%点\t75%点（月間相当の閲覧数＝直近60日の日別中央値×30）');
    for (const [k, b] of [['全体', t.overall] as const, ...Object.entries(t.byMajor)]) console.log(`${k}\t${b.n}\t${Math.round(b.p25)}\t${Math.round(b.p75)}`);
    return;
  }

  if (command === 'genres') {
    const q = args[0] ?? '';
    for (const [major, minors] of Object.entries(genreMap)) {
      const hits = minors.filter(m => !q || major.includes(q) || m.includes(q));
      if (hits.length) console.log(`${major}: ${hits.map(m => `${m}(${index.filter(e => e.major === major && e.minor === m).length})`).join('、')}`);
    }
    return;
  }

  if (command === 'examples') {
    const n = Number(option(args, '--n') ?? 20);
    const level = levelOption(args);
    const [major, minor] = args;
    if (!major) throw new Error('examples <大ジャンル> [小ジャンル] の形で指定してください');
    const t = readJson<(Thresholds & { views: Record<string, number> }) | null>(calibrationFile, null);
    let pool = index.filter(e => e.major === major && (!minor || e.minor === minor));
    if (level) {
      if (!t) throw new Error('--level を使うには先に calibrate を実行してください');
      pool = pool.filter(e => levelOf(t.views[answerKey(e.answer)] ?? null, e.major, t) === level);
    }
    const shuffled = pool.map(e => [Math.random(), e] as const).sort((a, b) => a[0] - b[0]).map(x => x[1]).slice(0, n);
    for (const e of shuffled) console.log(`${e.answer}\t${e.minor}\t${e.type}`);
    if (!shuffled.length) console.log('該当する答えがありません。大ジャンルだけで探すか、genres で名前を確認してください');
    return;
  }

  if (command === 'check') {
    const n = option(args, '--n');
    const level = levelOption(args);
    const excludes = options(args, '--exclude');
    const file = args[0];
    if (!file) throw new Error('check <候補.json> の形で指定してください');
    const t = readJson<Thresholds | null>(calibrationFile, null);
    if (!t) throw new Error('先に calibrate を実行してください');
    const candidates = readJson<Candidate[]>(file, []);
    const used = new Set<string>();
    for (const e of index) for (const a of [e.answer, ...e.aliases]) used.add(answerKey(a));
    // 作問済み・出題済みの答え: outputs/ と作業フォルダー（runs/、Git対象外）のCSV
    for (const csv of [...csvFiles('outputs'), ...csvFiles(path.join(dataDir, 'runs')), ...excludes]) for (const q of readQuestions(csv)) for (const a of [q.answer, ...q.aliases]) used.add(answerKey(a));
    // 既出などで除外が決まっている候補は問い合わせない
    const local = localReasons(candidates, used, genreMap);
    const found = await lookupAnswers(candidates.filter((_, i) => !local[i].length));
    let j = 0;
    const wiki = candidates.map((_, i) => local[i].length ? null : found[j++]);
    const checked = checkCandidates(candidates, wiki, used, t, genreMap, level);
    const picked = n ? selectDiverse(checked, Number(n)) : checked.filter(c => c.status === 'ok');
    const out = file.replace(/\.json$/i, '') + '.checked.json';
    writeJson(out, { checked, picked });
    for (const c of checked) {
      const mark = picked.includes(c) ? '採用' : c.status === 'ok' ? '予備' : '除外';
      // リダイレクトで別の記事（例: ポスト・イット→付箋）に解決したときは、閲覧数が答えを表さないことがあるので記事名を出す
      const article = c.wikiArticle && answerKey(c.wikiArticle) !== answerKey(c.answer) ? `（記事: ${c.wikiArticle}）` : '';
      const rank = c.percentile == null ? '-' : `${c.percentile}%`;
      console.log(`[${mark}] ${c.answer}${article}\t${c.major}／${c.minor}\t${c.type}\t${c.level ? levelNames[c.level] : '-'}\tジャンル内${rank}\t月${c.monthlyViews == null ? '-' : Math.round(c.monthlyViews)}${c.reasons.length ? '\t' + c.reasons.join('／') : ''}`);
    }
    console.log(`\n候補 ${checked.length}件／採用可能 ${checked.filter(c => c.status === 'ok').length}件／選定 ${picked.length}件${n && picked.length < Number(n) ? `（${n}件に足りません。候補を追加してください）` : ''}　結果: ${out}`);
    return;
  }

  if (command === 'facts') {
    const chars = Number(option(args, '--chars') ?? 6000);
    const keywords = (option(args, '--grep') ?? '').split(/[,、]/).filter(Boolean);
    if (!args.length) throw new Error('facts <記事名> の形で指定してください');
    const texts = await articleTexts(args, chars, keywords);
    for (const [i, title] of args.entries()) {
      const a = texts[i];
      console.log(a ? `=== ${a.title}
${a.url}
${a.text}
` : `=== ${title}: 記事が見つかりません
`);
    }
    return;
  }

  throw new Error('コマンドは index / calibrate / genres / examples / check / facts のどれかです');
}

main(process.argv.slice(2))
  .catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(() => {
    if (wikiStats.requests) console.error(`Wikipedia問い合わせ ${wikiStats.requests}回（制限などによる再試行 ${wikiStats.retries}回、待機 ${Math.round(wikiStats.waitedMs / 1000)}秒）`);
  });
