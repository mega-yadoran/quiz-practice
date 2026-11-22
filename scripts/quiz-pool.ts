/// <reference types="node" />
// 答え候補の選定ツール。使い方は docs/QUESTION_AUTHORING.md「答えの選び方」を参照。
//   npm run quiz:pool -- index <CSV> --source <名前>      手元の問題集から答え・ジャンルだけを登録
//   npm run quiz:pool -- calibrate                         登録済みの答えの閲覧数から難易度の目安を作る
//   npm run quiz:pool -- genres [語]                       ジャンル一覧（語を含むものだけ）
//   npm run quiz:pool -- examples <大ジャンル> [小ジャンル] [--n 20] [--level standard]   粒度の見本（答えだけ）
//   npm run quiz:pool -- expand <大ジャンル> [小ジャンル] [--seeds 12] [--control 12] [--seed 記事名]... [--n 60]   abcの答えの記事のリンク先から候補の種を集める
//   npm run quiz:pool -- check <候補.json> [--level standard] [--n 10] [--exclude <CSV>...]  候補の除外・難易度判定・選定
//   npm run quiz:pool -- facts <記事名>... [--chars 6000] [--grep 語,語]   作問・事実確認用にWikipediaの本文を表示（--grep で要約と該当段落だけ）
import fs from 'node:fs';
import path from 'node:path';
import { parseQuestionsCsv } from '../shared/csv';
import genres from './quiz-pool/genres.json';
import { answerKey, bandOf, buildIndex, checkCandidates, inLevelRange, localReasons, mergeIndex, percentileOf, selectDiverse, type Candidate, type IndexEntry, type Level, type Thresholds } from './quiz-pool/pool';
import { articleTexts, dataDir, isGenericTitle, linksOf, lookupAnswers, titleCandidates, viewsPeriod, wikiStats } from './quiz-pool/wiki';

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

/** 既出の答え：索引（手元の問題集）、作問済み・出題済みの outputs/ と作業フォルダー（runs/、Git対象外）のCSV、--exclude のCSV */
function usedAnswers(index: IndexEntry[], excludes: string[] = []): Set<string> {
  const used = new Set<string>();
  for (const e of index) for (const a of [e.answer, ...e.aliases]) used.add(answerKey(a));
  for (const csv of [...csvFiles('outputs'), ...csvFiles(path.join(dataDir, 'runs')), ...excludes]) for (const q of readQuestions(csv)) for (const a of [q.answer, ...q.aliases]) used.add(answerKey(a));
  return used;
}
const shuffle = <T>(list: T[]) => list.map(x => [Math.random(), x] as const).sort((a, b) => a[0] - b[0]).map(x => x[1]);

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
      pool = pool.filter(e => inLevelRange(percentileOf(t.views[answerKey(e.answer)] ?? null, e.major, t), level));
    }
    const shuffled = pool.map(e => [Math.random(), e] as const).sort((a, b) => a[0] - b[0]).map(x => x[1]).slice(0, n);
    for (const e of shuffled) console.log(`${e.answer}\t${e.minor}\t${e.type}`);
    if (!shuffled.length) console.log('該当する答えがありません。大ジャンルだけで探すか、genres で名前を確認してください');
    return;
  }

  if (command === 'expand') {
    // abcの答え（またはテーマの記事）の記事からリンク先を集め、私の知識に頼らない候補の種にする
    const n = Number(option(args, '--n') ?? 60);
    const explicit = options(args, '--seed');
    const seedCount = Number(option(args, '--seeds') ?? (explicit.length ? 0 : 12));
    const controlCount = Number(option(args, '--control') ?? 12);
    const [major, minor] = args;
    if (!major && !explicit.length) throw new Error('expand <大ジャンル> [小ジャンル] [--seeds 12] [--seed 記事名]... の形で指定してください');
    const pool = major ? index.filter(e => e.major === major && (!minor || e.minor === minor)) : [];
    const firstTitle = (e: IndexEntry) => titleCandidates(e.answer, e.aliases)[0];
    const seeds = [...explicit, ...shuffle(pool).slice(0, seedCount).map(firstTitle).filter(Boolean)];
    // 対照：ほかの大ジャンルのabcの答え。こちらにもリンクされる記事（出版社・元号・地名など）はジャンルの答えにならないので外す
    const controls = shuffle(index.filter(e => e.major !== major)).slice(0, controlCount).map(firstTitle).filter(Boolean);
    const all = await linksOf([...seeds, ...controls]);
    const controlKeys = new Set(controls.map(answerKey));
    const links = new Map([...all].filter(([title]) => !controlKeys.has(answerKey(title))));
    const common = new Set([...all].filter(([title]) => controlKeys.has(answerKey(title))).flatMap(([, list]) => list));
    const used = usedAnswers(index);
    const seedKeys = new Set([...seeds, ...links.keys()].map(answerKey));
    const from = new Map<string, Set<string>>();
    for (const [seed, list] of links) {
      for (const title of new Set(list)) {
        if (isGenericTitle(title) || common.has(title) || used.has(answerKey(title)) || seedKeys.has(answerKey(title))) continue;
        if (!from.has(title)) from.set(title, new Set());
        from.get(title)!.add(seed);
      }
    }
    // ほとんどのシードからリンクされる記事（日本・英語など）は、ジャンルの答えではなく一般的な記事とみなして外す
    const generic = links.size >= 4 ? Math.max(3, Math.ceil(links.size * 0.75)) : Infinity;
    const rows = shuffle([...from]).filter(([, s]) => s.size < generic).sort((a, b) => b[1].size - a[1].size).slice(0, n);
    console.log(`シード ${links.size}件: ${[...links.keys()].join('、')}`);
    for (const [title, s] of rows) console.log(`${title}\t${s.size}\t${[...s].join('、')}`);
    console.log(`\nリンク先 ${from.size}件から${rows.length}件を表示（2列目はリンク元のシード数。既出・年号・一覧・シード自身・一般的な記事・対照${all.size - links.size}件にもある記事を除外）`);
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
    const used = usedAnswers(index, excludes);
    // 既出などで除外が決まっている候補は問い合わせない
    const local = localReasons(candidates, used, genreMap);
    const found = await lookupAnswers(candidates.filter((_, i) => !local[i].length));
    let j = 0;
    const wiki = candidates.map((_, i) => local[i].length ? null : found[j++]);
    const checked = checkCandidates(candidates, wiki, used, t, genreMap, level);
    const picked = n ? selectDiverse(checked, Number(n), level) : checked.filter(c => c.status === 'ok');
    const out = file.replace(/\.json$/i, '') + '.checked.json';
    writeJson(out, { checked, picked });
    const clueNames = { deeper: '前フリを深く', easier: '前フリを易しく' } as const;
    for (const c of checked) {
      const mark = picked.includes(c) ? '採用' : c.status === 'ok' ? '予備' : '除外';
      // リダイレクトで別の記事（例: ポスト・イット→付箋）に解決したときは、閲覧数が答えを表さないことがあるので記事名を出す
      const article = c.wikiArticle && answerKey(c.wikiArticle) !== answerKey(c.answer) ? `（記事: ${c.wikiArticle}）` : '';
      const rank = c.percentile == null ? '-' : `${c.percentile}%`;
      const clue = c.status === 'ok' && c.clue ? `\t【${clueNames[c.clue]}】` : '';
      console.log(`[${mark}] ${c.answer}${article}\t${c.major}／${c.minor}\t${c.type}\tジャンル内${rank}\t月${c.monthlyViews == null ? '-' : Math.round(c.monthlyViews)}${clue}${c.reasons.length ? '\t' + c.reasons.join('／') : ''}`);
    }
    const bins = [0, 1, 2, 3].map(b => picked.filter(p => p.percentile != null && Math.min(3, Math.floor(p.percentile / 25)) === b).length);
    console.log(`\n候補 ${checked.length}件／採用可能 ${checked.filter(c => c.status === 'ok').length}件／選定 ${picked.length}件${n && picked.length < Number(n) ? `（${n}件に足りません。候補を追加してください）` : ''}　結果: ${out}`);
    if (n && level) console.log(`選定のジャンル内順位: 0〜25% ${bins[0]}件・25〜50% ${bins[1]}件・50〜75% ${bins[2]}件・75〜100% ${bins[3]}件／前フリで調整 ${picked.filter(p => p.clue).length}件（上限 ${Math.floor(Number(n) / 2)}件）`);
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

  throw new Error('コマンドは index / calibrate / genres / examples / expand / check / facts のどれかです');
}

main(process.argv.slice(2))
  .catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; })
  .finally(() => {
    if (wikiStats.requests) console.error(`Wikipedia問い合わせ ${wikiStats.requests}回（制限などによる再試行 ${wikiStats.retries}回、待機 ${Math.round(wikiStats.waitedMs / 1000)}秒）`);
  });
