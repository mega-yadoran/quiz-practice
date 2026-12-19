import type { IpadicFeatures, Tokenizer } from 'kuromoji';
import { beforeAll, describe, expect, it } from 'vitest';
import { answerLeaks, applyAllowlist, readingCandidates, lintQuestion, parseAllowlist, spokenLength, type LintQuestion } from '../scripts/quiz-lint/rules';
import { loadTokenizer } from '../scripts/quiz-lint/tokenizer';

let tokenizer: Tokenizer<IpadicFeatures>;
beforeAll(async () => { tokenizer = await loadTokenizer(); }, 60_000);

const q = (text: string, answer = '答え', extra: Partial<LintQuestion> = {}): LintQuestion => ({ id: 't1', text, answer, aliases: [], ...extra });
const rules = (question: LintQuestion) => lintQuestion(question, tokenizer).map(f => `${f.rule}:${f.level}:${f.field}`);

describe('作問リンタ', () => {
  it('指示書の良問例は何も検出しない', () => {
    expect(rules(q('落ちぶれた蒲団屋の主人・源七と銘酒屋の酌婦・お力の悲恋を描いた、樋口一葉の短編小説は何でしょう？', '『にごりえ』'))).toEqual([]);
  });

  it('読点は「」『』（）の外だけを数え、2個以上を出荷停止にする', () => {
    const base = '東西の交易路として「ベルリン、ビザンティウム、バグダード」を結ぶ構想が語られた、ドイツ帝国の鉄道政策は何でしょう？';
    expect(rules(q(base))).not.toContain('comma:error:text');
    expect(rules(q('ある国で生まれ、別の国で育ち、のちに第三の国で活躍した、架空の人物として作られた例は誰でしょう？'))).toContain('comma:error:text');
  });

  it('字数は読み上げ用文章を優先し、伏せ字の前置きと丸括弧の中身を除いて数える', () => {
    expect(spokenLength({ text: '〇〇には答えが入ります。瘤（こぶ）あいう', reading: '' })).toEqual({ field: 'text', length: 4 });
    expect(spokenLength({ text: '___には答えが入ります。瘤（こぶ）あいう', reading: '' })).toEqual({ field: 'text', length: 4 });
    expect(spokenLength({ text: '短い', reading: 'ほにゃららには答えが入ります。読み上げ（よみ）' })).toEqual({ field: 'reading', length: 4 });
    expect(rules(q('短すぎる問題は何でしょう？'))).toContain('length:error:text');
  });

  it('文末が「でしょう？」でない・半角?・「どこでしょう」を出荷停止にする', () => {
    const long = 'ドイツの首都として知られ、東西に分かれていた歴史を持ちながら現在も多くの観光客が訪れる都市は';
    expect(rules(q(long + '何でしょう?'))).toContain('ending:error:text');
    expect(rules(q(long + 'どこでしょう？'))).toContain('ending:error:text');
    expect(rules(q(long + '何。'))).toContain('ending:error:text');
    expect(rules(q(long + '何でしょう？', 'ベルリン', { reading: long + '何？' }))).toContain('ending:error:reading');
  });

  it('答えの字面は全体一致と中核の断片で検出し、一般カテゴリ語とひらがなの断片は除く', () => {
    const treaty = { answer: 'マーストリヒト条約', aliases: [] };
    expect(answerLeaks('共通通貨ユーロの導入を定めた条約は何でしょう？', treaty)).toEqual([]);
    expect(answerLeaks('マーストリヒトで調印された条約は何でしょう？', treaty)).toEqual(['マーストリヒト']);
    expect(answerLeaks('奴隷制の廃止をうたった宣言は何でしょう？', { answer: '奴隷解放宣言', aliases: [] })).toEqual(['奴隷']);
    expect(answerLeaks('ひとが海辺で見つける生き物は何でしょう？', { answer: 'ひとで', aliases: ['ヒトデ'] })).toEqual([]);
    expect(answerLeaks('〇〇には答えが入ります。世界〇〇サミットが開かれる活動は何でしょう？', { answer: 'コスプレ', aliases: [] })).toEqual([]);
    expect(answerLeaks('CNNとも略される手法は何でしょう？', { answer: 'cnn', aliases: [] })).toEqual(['cnn']);
  });

  it('連用中止を警告し、名詞＋「で、」と引用内の読点は除く', () => {
    expect(rules(q('景気循環に名を残し、ノーベル経済学賞を受賞したアメリカの経済学者は誰でしょう？'))).toContain('renyou:warning:text');
    expect(rules(q('寝釈迦仏で有名で、マッサージの総本山ともされるバンコクの寺院は何でしょう？'))).toContain('renyou:warning:text');
    expect(rules(q('『ジョジョの奇妙な冒険』第4部で、杜王町に潜む殺人鬼として登場する人物は誰でしょう？'))).not.toContain('renyou:warning:text');
    expect(rules(q('「ソロモンよ、私は帰ってきた」と叫んだ、ジオン軍の残党を率いるエースは誰でしょう？'))).not.toContain('renyou:warning:text');
  });

  it('助詞と疑問詞の不一致・概念の『』・語幹重複を警告する', () => {
    expect(rules(q('景気が停滞しているのに物価が継続的に上がり続ける経済の状態を何でしょう？'))).toContain('particle:warning:text');
    expect(rules(q('観測すると運動量と位置を同時に確定できないとする『不確定性原理』を唱えた物理学者は誰でしょう？'))).toContain('bracket:warning:text');
    expect(rules(q('大河ドラマのテーマ曲を作曲した、映画音楽でも活躍した日本の作曲家は誰でしょう？'))).toContain('stemOverlap:warning:text');
  });

  it('手垢述語は1回で注意、2回で警告にする', () => {
    expect(rules(q('ケシの花を描いた『ウニッコ柄』で有名な、フィンランドのデザインブランドは何でしょう？'))).toContain('stockPhrase:notice:text');
    expect(rules(q('ケシの花の柄で知られ、北欧の家具でも有名な、フィンランドのデザインブランドは何でしょう？'))).toContain('stockPhrase:warning:text');
  });

  it('除外ファイルで理由付きの項目を外し、使われていない除外を報告する', () => {
    const { allow, errors } = parseAllowlist({ t1: { comma: '3項目の列挙' }, t2: { length: '固有名が長い' } });
    expect(errors).toEqual([]);
    const findings = lintQuestion(q('ある国で生まれ、別の国で育ち、のちに第三の国で活躍した、架空の人物として作られた例は誰でしょう？'), tokenizer);
    const result = applyAllowlist(findings, allow, new Set(['t1']));
    expect(result.findings.map(f => f.rule)).not.toContain('comma');
    expect(result.allowed.map(f => f.rule)).toEqual(['comma']);
    expect(result.unusedAllows).toEqual([{ id: 't2', rule: 'length（該当する問題IDなし）' }]);
    expect(parseAllowlist({ t1: { unknown: 'x', comma: '' } }).errors).toHaveLength(2);
    expect(parseAllowlist([]).errors).toHaveLength(1);
  });
});

describe('読みの候補', () => {
  it('英単語・読みの割れる語を挙げ、読み指定で覆った語と大文字の略語は除く', () => {
    expect(readingCandidates({ text: '表を作ったBabbageはCPUを使ったでしょう？' }, tokenizer)).toEqual(['Babbage', '表']);
    expect(readingCandidates({ text: '表を作ったBabbageはCPUを使ったでしょう？', readingHints: '表=ひょう|Babbage=バベッジ' }, tokenizer)).toEqual([]);
    expect(readingCandidates({ text: 'Babbageの表', reading: 'バベッジのひょう' }, tokenizer)).toEqual([]);
  });

  it('伏せ字の〇〇は読み指定「〇〇=まるまる」がなければ挙げる', () => {
    const text = '〇〇には答えが入ります。世界〇〇サミットが開かれる活動は何でしょう？';
    expect(readingCandidates({ text }, tokenizer)).toContain('〇〇');
    expect(readingCandidates({ text, readingHints: '〇〇=まるまる' }, tokenizer)).toEqual([]);
  });
});
