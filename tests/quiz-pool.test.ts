import { describe, expect, it } from 'vitest';
import { answerKey, bandOf, buildIndex, checkCandidates, inferType, levelOf, mergeIndex, percentileOf, selectDiverse, type Candidate, type Thresholds } from '../scripts/quiz-pool/pool';
import { lastTwelveMonths, titleCandidates } from '../scripts/quiz-pool/wiki';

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

  it('既出・候補内の重複・一覧にないジャンル・数字・記事なし・難易度違いを除外する', () => {
    const c = (answer: string, extra: Partial<Candidate> = {}): Candidate => ({ answer, major: '科学', minor: '物理学', ...extra });
    const checked = checkCandidates(
      [c('既出語'), c('新語'), c('しんご', { aliases: ['新語'] }), c('語', { minor: '文学' }), c('1868'), c('無記事'), c('曖昧'), c('有名語')],
      [wiki(600), wiki(600), wiki(600), wiki(600), wiki(600), wiki(null, null), wiki(null, 'X', true), wiki(9000)],
      new Set(['既出語']), thresholds, genres, 'standard',
    );
    expect(checked.map(x => x.status)).toEqual(['rejected', 'ok', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
    expect(checked[7].reasons[0]).toContain('易しめ');
  });

  it('小ジャンルと答えの種類が偏らないように選ぶ', () => {
    const ok = (answer: string, minor: string, type: Candidate['type']) => checkCandidates([{ answer, major: '科学', minor, type }], [wiki(600)], new Set(), thresholds, genres)[0];
    const picked = selectDiverse([ok('a', '物理学', '人物'), ok('b', '物理学', '人物'), ok('c', '化学', '用語'), ok('d', '生物学', '人物')], 3);
    expect(picked.map(p => p.answer)).toEqual(['a', 'c', 'd']);
  });

  it('記事名の候補から『』と読みを外し、ひらがなだけの別解は使わない', () => {
    expect(titleCandidates('『サーカス』', ['さーかす', 'Circus'])).toEqual(['サーカス', 'Circus']);
    expect(lastTwelveMonths(new Date(Date.UTC(2026, 10, 22)))).toEqual({ start: '20251101', end: '20261031' });
  });
});
