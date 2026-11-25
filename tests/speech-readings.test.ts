import { afterEach, describe, expect, it, vi } from 'vitest';
import { googleInput, parseReadingHints, plainSpeech, speechParts, ssmlSpeech, dictionaryEntrySchema } from '../shared/speech';
import { questionSchema } from '../shared/model';
import { parseQuestionsCsv, questionsCsv } from '../shared/csv';
import { synthesize } from '../worker/speech';

afterEach(() => { vi.unstubAllGlobals(); });
const hints = (raw: string) => parseReadingHints(raw).hints;

describe('読み指定', () => {
  it('「語=読み」を | で区切り、全角記号やアクセント記号も受け付ける', () => {
    expect(parseReadingHints('表=ひょう｜Babbage＝バベッジ|箸=＾は！し')).toEqual({ errors: [], hints: [
      { term: '表', reading: 'ひょう' }, { term: 'Babbage', reading: 'バベッジ' }, { term: '箸', reading: '^は!し' }] });
  });
  it('読みが仮名でない・形式違い・アクセント記号の重複は保存前に拒否する', () => {
    expect(parseReadingHints('表').errors[0]).toContain('語=読み');
    expect(parseReadingHints('表=hyou').errors[0]).toContain('ひらがな');
    expect(parseReadingHints('橋=^は!し!').errors[0]).toContain('1つまで');
    expect(questionSchema.safeParse({ id: 'q1', text: '問題', answer: '答え', readingHints: '表=漢字' }).success).toBe(false);
    expect(dictionaryEntrySchema.safeParse({ term: 'A|B', reading: 'えー' }).success).toBe(false);
  });
  it('問題ごとの指定を辞書より優先し、長い語から置き換える', () => {
    const parts = speechParts('表計算ソフトの表と表彰台', hints('表=ひょう'), [{ term: '表', reading: 'おもて' }, { term: '表計算', reading: 'ひょうけいさん' }]);
    expect(parts).toEqual([{ text: '表計算', reading: 'ひょうけいさん' }, { text: 'ソフトの' }, { text: '表', reading: 'ひょう' }, { text: 'と' }, { text: '表', reading: 'ひょう' }, { text: '彰台' }]);
    expect(plainSpeech(speechParts('箸を使う', hints('箸=^は!し')))).toBe('はしを使う');
  });
  it('丸括弧の除去後に置き換え、SSMLでは記号をエスケープする', () => {
    const parts = speechParts('A&B（注）の<表>', hints('表=ひょう'));
    expect(ssmlSpeech(parts)).toBe('<speak>A&amp;Bの&lt;<phoneme alphabet="yomigana" ph="ひょう">表</phoneme>&gt;</speak>');
  });
  it('読み指定がなければ従来どおりの文章をそのまま送る', () => {
    expect(googleInput(speechParts('A&B<表>（よみ）'))).toEqual({ text: 'A&B<表>' });
  });
  it('Google音声へは読み指定がある問題だけSSMLで送る', async () => {
    const fetcher = vi.fn().mockImplementation(async () => Response.json({ audioContent: btoa('MP3') })); vi.stubGlobal('fetch', fetcher);
    await synthesize('表を見る', '表=ひょう', [], 'test-key', 'ja-JP-Standard-D');
    await synthesize('表を見る', '', [], 'test-key', 'ja-JP-Standard-D');
    await synthesize('表を見る', '', [{ term: '表', reading: 'ひょう' }], 'test-key', 'ja-JP-Standard-D');
    const inputs = fetcher.mock.calls.map(c => JSON.parse(c[1].body).input);
    expect(inputs).toEqual([
      { ssml: '<speak><phoneme alphabet="yomigana" ph="ひょう">表</phoneme>を見る</speak>' },
      { text: '表を見る' },
      { ssml: '<speak><phoneme alphabet="yomigana" ph="ひょう">表</phoneme>を見る</speak>' }]);
  });
  it('SSMLのタグを含めたUTF-8上限を確認する', async () => {
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await expect(synthesize('表'.repeat(400), '表=ひょう', [], 'test-key', 'ja-JP-Standard-D')).rejects.toThrow('5,000');
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('読み指定のCSV', () => {
  it('列があれば読み込み・書き出しし、列がないCSVでは既存の指定を変えない（未指定）', () => {
    const withColumn = parseQuestionsCsv('問題ID,問題文,正解,読み指定\nq1,表を見る,表,表=ひょう\nq2,問題,答え,\n');
    expect(withColumn.errors).toEqual([]);
    expect(withColumn.questions.map(q => q.readingHints)).toEqual(['表=ひょう', '']);
    expect(questionsCsv(withColumn.questions)).toContain('表=ひょう');
    const without = parseQuestionsCsv('id,text,answer\nq1,表を見る,表\n');
    expect(without.questions[0].readingHints).toBeUndefined();
    expect(parseQuestionsCsv('id,text,answer,readingHints\nq1,表,表,表=hyou\n').errors[0]).toContain('ひらがな');
  });
});
