import { describe, expect, it } from 'vitest';
import { answerKey, bandOf, buildIndex, checkCandidates, inferType, levelOf, localReasons, mergeIndex, percentileOf, selectDiverse, type Candidate, type Thresholds } from '../scripts/quiz-pool/pool';
import { monthlyFromDaily, pickText, titleCandidates, viewsPeriod } from '../scripts/quiz-pool/wiki';

const genres = { 科学: ['物理学', '化学', '生物学'], 日本史: ['江戸時代'] };
const thresholds: Thresholds = { overall: { p25: 1000, p75: 10000, n: 800 }, byMajor: { 科学: { p25: 500, p75: 5000, n: 100 }, 日本史: { p25: 0, p75: 1, n: 3 } }, sampleSize: 800, period: 'x' };
const wiki = (views: number | null, title: string | null = 'T', disambiguation = false) => ({ title, disambiguation, monthlyViews: views });

describe('答え候補の選定', () => {
  it('答えの種類を問題文の文末と『』から推定する', () => {
    expect(inferType({ text: '…作曲家は誰でしょう？', answer: 'すぎやまこういち' })).toBe('人物');
    expect(inferType({ text: '…漫画は何でしょう？', answer: '『タッチ』' })).toBe('作品');
    expect(inferType({ text: '…ことを何というでしょう？', answer: '推敲' })).toBe('用語');
    expect(inferType({ text: '…風は何でしょう？', answer: '偏西風' })).toBe('その他');
  });

  it('索引は答えとジャンルだけを持ち、同じ出典を置き換える', () => {
    const entries = buildIndex([{ text: '問題文', answer: 'A', aliases: ['a'], majorCategory: '科学', minorCategory: '化学' }], 'abc');
    expect(entries).toEqual([{ answer: 'A', aliases: ['a'], major: '科学', minor: '化学', type: 'その他', source: 'abc' }]);
    expect(JSON.stringify(entries)).not.toContain('問題文');
    expect(mergeIndex([...entries, { ...entries[0], source: 'other' }], [{ ...entries[0], answer: 'B' }], 'abc').map(e => e.answer)).toEqual(['A', 'B']);
  });

  it('答えの同一判定で括弧・中黒・全角半角・大小文字の違いを吸収する', () => {
    expect(answerKey('『ナディア・コマネチ』')).toBe(answerKey('ナディアコマネチ'));
    expect(answerKey('ＱＲコード')).toBe(answerKey('qrコード'));
    expect(answerKey('瘤（こぶ）')).toBe('瘤');
  });

  it('難易度は大ジャンルの分布で判定し、件数が少ないジャンルは全体の分布を使う', () => {
    expect(bandOf([1, 2, 3, 4, 5])).toEqual({ p25: 2, p75: 4, n: 5 });
    expect(levelOf(6000, '科学', thresholds)).toBe('easy');
    expect(levelOf(600, '科学', thresholds)).toBe('standard');
    expect(levelOf(400, '科学', thresholds)).toBe('hard');
    expect(levelOf(600, '日本史', thresholds)).toBe('hard');
    expect(levelOf(null, '科学', thresholds)).toBeNull();
  });

  it('ジャンル内順位は大ジャンルの分布（少なければ全体）で求める', () => {
    const t: Thresholds = { ...thresholds, samples: { 科学: Array.from({ length: 40 }, (_, i) => i * 100), 日本史: [1, 2, 3] } };
    expect(percentileOf(2000, '科学', t)).toBe(50);
    // 日本史は3件しかないので全体（43件）のうち2より小さい2件 → 5%
    expect(percentileOf(2, '日本史', t)).toBe(5);
    expect(percentileOf(2000, '科学', thresholds)).toBeNull();
  });

  // 科学の分布: 0, 100, …, 3900（40件）。600 は下から15%、9000 は100%
  const sampled: Thresholds = { ...thresholds, samples: { 科学: Array.from({ length: 40 }, (_, i) => i * 100) } };

  it('既出・候補内の重複・一覧にないジャンル・数字・記事なし・極端な閲覧数を除外する', () => {
    const c = (answer: string, extra: Partial<Candidate> = {}): Candidate => ({ answer, major: '科学', minor: '物理学', ...extra });
    const checked = checkCandidates(
      [c('既出語'), c('新語'), c('しんご', { aliases: ['新語'] }), c('語', { minor: '文学' }), c('1868'), c('無記事'), c('曖昧'), c('有名語')],
      [wiki(600), wiki(600), wiki(600), wiki(600), wiki(600), wiki(null, null), wiki(null, 'X', true), wiki(9000)],
      new Set(['既出語']), sampled, genres, 'standard',
    );
    expect(checked.map(x => x.status)).toEqual(['rejected', 'ok', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
    expect(checked[7].reasons[0]).toContain('有名すぎる');
  });

  it('abc程度は5〜95%を採用し、25〜75%を外れた答えには前フリの調整を付ける', () => {
    const one = (views: number, level: 'easy' | 'standard' | 'hard') => checkCandidates([{ answer: 'x', major: '科学', minor: '物理学' }], [wiki(views)], new Set(), sampled, genres, level)[0];
    expect([one(300, 'standard').clue, one(2000, 'standard').clue, one(3500, 'standard').clue]).toEqual(['easier', null, 'deeper']);
    expect(one(100, 'standard').status).toBe('rejected'); // 3%
    expect(one(9000, 'easy').status).toBe('ok'); // 易しめには上限がない
    expect(one(2000, 'easy').clue).toBe('easier');
    expect(one(3500, 'hard').status).toBe('rejected');
  });

  it('難易度の指定があると、順位の区間をabcの分布に合わせ、前フリの調整は半分までにする', () => {
    const pool = checkCandidates(
      [300, 3500, 3600, 3700, 1200, 2200, 2800, 1500].map((v, i): Candidate => ({ answer: `a${i}`, major: '科学', minor: '物理学' })),
      [300, 3500, 3600, 3700, 1200, 2200, 2800, 1500].map(v => wiki(v)), new Set(), sampled, genres, 'standard',
    );
    const picked = selectDiverse(pool, 4, 'standard');
    expect(picked.filter(p => p.clue).length).toBeLessThanOrEqual(2);
    expect(picked.map(p => Math.floor(p.percentile! / 25)).sort()).toEqual([0, 1, 2, 3]);
  });

  it('小ジャンルと答えの種類が偏らないように選ぶ', () => {
    const ok = (answer: string, minor: string, type: Candidate['type']) => checkCandidates([{ answer, major: '科学', minor, type }], [wiki(600)], new Set(), thresholds, genres)[0];
    const picked = selectDiverse([ok('a', '物理学', '人物'), ok('b', '物理学', '人物'), ok('c', '化学', '用語'), ok('d', '生物学', '人物')], 3);
    expect(picked.map(p => p.answer)).toEqual(['a', 'c', 'd']);
  });

  it('記事名の候補から『』と読みを外し、ひらがなだけの別解は使わない', () => {
    expect(titleCandidates('『サーカス』', ['さーかす', 'Circus'])).toEqual(['サーカス', 'Circus']);
    expect(viewsPeriod(new Date(Date.UTC(2026, 10, 22)))).toBe('daily60-202611');
  });

  it('閲覧数は日別の中央値×30で、閲覧のない日（null）は0として数える', () => {
    expect(monthlyFromDaily({ a: 10, b: 30, c: null })).toBe(300);
    expect(monthlyFromDaily({ a: 10, b: 20, c: 40, d: 100 })).toBe(900);
    expect(monthlyFromDaily({})).toBeNull();
  });

  it('既出などの手元で分かる理由がある候補は、問い合わせを省いても記事なし扱いにしない', () => {
    const cands: Candidate[] = [{ answer: '既出語', major: '科学', minor: '物理学' }, { answer: '新語', major: '科学', minor: '物理学' }];
    expect(localReasons(cands, new Set(['既出語']), genres).map(r => r.length)).toEqual([1, 0]);
    const checked = checkCandidates(cands, [null, wiki(600)], new Set(['既出語']), thresholds, genres);
    expect(checked[0].reasons).toEqual(['既存の問題・問題集に同じ答えがある']);
    expect(checked[1].status).toBe('ok');
  });

  it('--grep では冒頭の要約と語を含む段落だけを並べる', () => {
    const text = '要約の段落。\n== 歴史 ==\n関係ない段落。\n平松庚三が語った段落。\n== 脚注 ==';
    expect(pickText(text, 1000, ['平松'])).toBe('要約の段落。\n…\n平松庚三が語った段落。');
    expect(pickText(text, 5)).toBe('要約の段落');
  });
});
