import { describe, expect, it } from 'vitest';
import { normalizeAnswer, isCorrect, judgeAnswer, questionSchema } from '../shared/model';
import { parseQuestionsCsv, parseCriteria, questionsCsv, sampleQuestions } from '../shared/csv';
import app, { type Bindings } from '../worker';
import { allowedRatings, automaticRating, countdownLabel, intervalLabel, reviewDay } from '../shared/review';
import { previewReview, scheduleReview } from '../shared/schedule';

describe('回答の照合', () => {
  it('全角半角・大文字小文字・前後の空白を吸収する', () => {
    expect(normalizeAnswer('　ＡｂＣ１２３　')).toBe('abc123');
    expect(isCorrect(' １１人 ', { answer: '11人', aliases: [] })).toBe(true);
  });
  it('ひらがなや略称は登録した場合だけ正解にする', () => {
    expect(isCorrect('ふじさん', { answer: '富士山', aliases: [] })).toBe(false);
    expect(isCorrect('ふじさん', { answer: '富士山', aliases: ['ふじさん'] })).toBe(true);
    expect(isCorrect('富士', { answer: '富士山', aliases: [] })).toBe(false);
  });
  it('『』と「」（半角の｢｣も）は同じかぎ括弧として扱い、括弧の有無は区別する', () => {
    const q = { answer: '組曲『ニコニコ動画』', aliases: [] };
    expect(isCorrect('組曲「ニコニコ動画」', q)).toBe(true);
    expect(isCorrect('組曲｢ニコニコ動画｣', q)).toBe(true);
    expect(isCorrect('組曲ニコニコ動画', q)).toBe(false);
    expect(judgeAnswer('「千と千尋」', { answer: '『千と千尋』', aliases: [], retryAliases: [] })).toBe('correct');
  });
  it('空白のみの回答、部分一致、内部のスペース違いを通さない', () => {
    expect(isCorrect('　', { answer: '富士山', aliases: [] })).toBe(false);
    expect(isCorrect('NewYork', { answer: 'New York', aliases: [] })).toBe(false);
  });
});
describe('CSV取り込み', () => {
  it('日本語・引用符・カンマ・改行・別解を往復できる', () => {
    const questions = [{ ...sampleQuestions[0], text: '「A,B」と\n"C"の問題', note: '解説\n2行目' }];
    const parsed = parseQuestionsCsv(questionsCsv(questions));
    expect(parsed.errors).toEqual([]);
    expect(parsed.questions).toEqual(questions.map(q => ({ ...q, readingHints: q.readingHints ?? '' })));
  });
  it('日本語の列名も受け付ける', () => {
    const parsed = parseQuestionsCsv('問題ID,問題文,正解,別解\nq1,山は？,富士山,ふじさん|フジサン');
    expect(parsed.errors).toEqual([]);
    expect(parsed.questions[0].aliases).toEqual(['ふじさん', 'フジサン']);
  });
  it('重複ID・空の正解・列不足・10000問超過を拒否する', () => {
    expect(parseQuestionsCsv('id,text,answer\nq1,a,b\nq1,c,d').errors.join()).toContain('重複');
    expect(parseQuestionsCsv('id,text,answer\nq1,a,').errors.length).toBeGreaterThan(0);
    expect(parseQuestionsCsv('id,text\nq1,a').errors.join()).toContain('必須の列');
    expect(parseQuestionsCsv('id,text,answer\n' + Array.from({ length: 10001 }, (_, i) => `q${i},a,b`).join('\n')).errors.join()).toContain('10000問');
  });
  it('HTMLなどをIDとして使わない', () => {
    expect(questionSchema.safeParse({ ...sampleQuestions[0], id: '<script>' }).success).toBe(false);
  });
});
describe('公開時のアクセス制御', () => {
  it('未設定の公開環境では画面もAPIも閉じる', async () => {
    const env = { ENVIRONMENT: 'production', OWNER_EMAIL: 'owner@example.com' } as Bindings;
    expect((await app.request('https://quiz.example.com/', {}, env)).status).toBe(503);
    expect((await app.request('https://quiz.example.com/api/me', {}, env)).status).toBe(503);
  });
  it('設定があってもAccessの署名済みトークンがない要求を拒否する', async () => {
    const env = { ENVIRONMENT: 'production', OWNER_EMAIL: 'owner@example.com', ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com', ACCESS_AUD: 'test' } as Bindings;
    expect((await app.request('https://quiz.example.com/api/me', {}, env)).status).toBe(401);
  });
  it('local設定を誤って公開しても外部ホストでは認証を省略しない', async () => {
    const env = { ENVIRONMENT: 'local', OWNER_EMAIL: 'owner@example.com' } as Bindings;
    expect((await app.request('https://quiz.example.com/api/me', {}, env)).status).toBe(503);
    expect((await app.request('http://127.0.0.1/api/me', {}, env)).status).toBe(200);
  });
  it('外部サイトからの更新要求とフォーム投稿を拒否する', async () => {
    const env = { ENVIRONMENT: 'local', OWNER_EMAIL: 'owner@example.com' } as Bindings;
    expect((await app.request('http://127.0.0.1/api/import', { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '[]' }, env)).status).toBe(403);
    expect((await app.request('http://127.0.0.1/api/import', { method: 'POST', body: 'x=y' }, env)).status).toBe(415);
  });
});

describe('問題集・ジャンル・再回答のCSV', () => {
  it('800問を番号と問題集名で識別し、別の問題集と衝突させない', () => {
    const csv = ',大ジャンル,小ジャンル,問題文,答え,別解・正誤判定基準\n' + Array.from({ length: 800 }, (_, i) => (i + 1) + ',科学,単位,単位は？,カンデラ,△：cd').join('\n');
    const parsed = parseQuestionsCsv(csv, { collection: 'abc本戦' });
    expect(parsed.errors).toEqual([]);
    expect(parsed.questions).toHaveLength(800);
    expect(parsed.questions[0]).toMatchObject({ id: 'abc本戦-1', collection: 'abc本戦', majorCategory: '科学', minorCategory: '単位', retryAliases: ['cd'] });
    expect(parseQuestionsCsv(csv, { collection: '別問題集' }).questions[0].id).not.toBe(parsed.questions[0].id);
    expect(parseQuestionsCsv(csv).errors.length).toBeGreaterThan(0);
  });
  it('○・△・英語表記を分離し、×をメモにも保存しない', () => {
    const parsed = parseCriteria('candela\\n○：カンデラ単位\n△：（早く押して）cd、シーディー\n×：ルクス');
    expect(parsed.aliases).toEqual(['candela', 'カンデラ単位']);
    expect(parsed.retryAliases).toEqual(['cd', 'シーディー']);
    expect(parsed.note).not.toContain('ルクス');
    expect(parseCriteria('△：『大魔界村』『超魔界村』').retryAliases).toEqual(['大魔界村', '超魔界村']);
    expect(parseCriteria('△：(COOH)2').retryAliases).toEqual(['(COOH)2']);
  });
  it('読み・作品名の表記を別解にし、新しい列を往復できる', () => {
    const parsed = parseQuestionsCsv(',問題文,答え,別解・正誤判定基準\n1,誰？,夏目漱石（なつめ・そうせき）,○：漱石', { collection: '本' });
    expect(parsed.questions[0].aliases).toContain('夏目漱石');
    expect(parsed.questions[0].aliases).toContain('なつめそうせき');
    expect(parseQuestionsCsv(questionsCsv(parsed.questions)).questions).toEqual(parsed.questions.map(q => ({ ...q, readingHints: '' })));
  });
  it('登録した△だけを再回答にし、正解を優先する', () => {
    const q = { answer: 'カンデラ', aliases: ['candela'], retryAliases: ['cd', 'candela'] };
    expect(judgeAnswer('ＣＤ', q)).toBe('retry');
    expect(judgeAnswer('candela', q)).toBe('correct');
    expect(judgeAnswer('ルクス', q)).toBe('incorrect');
    expect(judgeAnswer('', q)).toBe('incorrect');
  });
});

 it('nested pages and single-question API require authentication', async () => {
  const env = { ENVIRONMENT: 'production', OWNER_EMAIL: 'owner@example.com', ACCESS_TEAM_DOMAIN: 'test.cloudflareaccess.com', ACCESS_AUD: 'test' } as Bindings;
  for (const path of ['/practice', '/questions/new', '/questions/test/edit', '/questions/import', '/questions/collections', '/favorites/test/edit', '/api/questions/test']) expect((await app.request('https://quiz.example.com' + path, {}, env)).status).toBe(401);
});

describe('復習（間隔反復）', () => {
  it('日本時間4時で日付を切り替える', () => {
    expect(reviewDay(new Date('2026-12-19T18:59:00Z'))).toEqual({ start: '2026-12-18T19:00:00.000Z', end: '2026-12-19T19:00:00.000Z' }); // 3:59 JST
    expect(reviewDay(new Date('2026-12-19T19:00:00Z'))).toEqual({ start: '2026-12-19T19:00:00.000Z', end: '2026-12-20T19:00:00.000Z' }); // 4:00 JST
  });
  it('判定から評価を決める（正解扱いは正解と同じ）', () => {
    expect(automaticRating({ correct: false, skipped: false })).toBe(1);
    expect(automaticRating({ correct: false, skipped: true })).toBe(1);
    expect(automaticRating({ correct: true, skipped: false })).toBe(3);
    expect(automaticRating({ correct: true, skipped: false, retried: true })).toBe(2);
    expect(allowedRatings({ correct: true, skipped: false })).toEqual([2, 3, 4]);
    expect(allowedRatings({ correct: false, skipped: false })).toEqual([1]);
  });
  it('次回までの間隔を日本語で表す', () => {
    const from = '2026-12-19T10:00:00.000Z';
    expect(intervalLabel(from, '2026-12-19T10:10:00.000Z')).toBe('10分後');
    expect(intervalLabel(from, '2026-12-19T13:00:00.000Z')).toBe('3時間後');
    expect(intervalLabel(from, '2026-12-22T10:00:00.000Z')).toBe('3日後');
    expect(intervalLabel(from, '2027-03-19T10:00:00.000Z')).toBe('3か月後');
  });
  it('再出題までの残り時間をmm:ssで表す', () => {
    expect(countdownLabel(10 * 60_000)).toBe('10:00');
    expect(countdownLabel(9 * 60_000 + 41_200)).toBe('09:42');
    expect(countdownLabel(500)).toBe('00:01');
    expect(countdownLabel(0)).toBe('');
    expect(countdownLabel(3600_000 + 5_000)).toBe('1:00:05');
  });
  it('FSRSで次回を決め、同じ入力なら同じ結果にする', () => {
    const now = new Date('2026-12-19T10:00:00.000Z');
    const fresh = { state: 0, due: now.toISOString(), stability: 0, difficulty: 0, elapsed_days: 0, scheduled_days: 0, learning_steps: 0, reps: 0, lapses: 0, last_review: null };
    const again = scheduleReview(fresh, 1, now);
    expect(again.state).toBe(1);
    expect(new Date(again.due).getTime() - now.getTime()).toBe(10 * 60_000);
    const good = scheduleReview(fresh, 3, now);
    expect(good.state).toBe(2);
    expect(good.scheduled_days).toBeGreaterThanOrEqual(1);
    expect(scheduleReview(good, 3, new Date(good.due))).toEqual(scheduleReview(good, 3, new Date(good.due)));
    const lapse = scheduleReview(good, 1, new Date(good.due));
    expect(lapse.state).toBe(3);
    expect(lapse.lapses).toBe(1);
    expect(previewReview(fresh, [2, 3, 4], now).map(o => o.rating)).toEqual([2, 3, 4]);
  });
});
