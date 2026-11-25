import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// 本文のキャッシュを手元の作問データと混ぜないよう、一時フォルダーを使ってから読み込む
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-articles-'));
let wiki: typeof import('../scripts/quiz-pool/wiki');
beforeAll(async () => { process.env.QUIZ_DATA_DIR = dir; wiki = await import('../scripts/quiz-pool/wiki'); });
afterAll(() => { vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('記事本文のプレーンテキスト化', () => {
  it('リンク・強調・注記・情報欄・表・画像を除き、本文の語を持つテンプレートは語を残す', () => {
    const src = [
      '{{Infobox 人物|名前=X|生年=1800}}',
      "'''ボレロ'''（{{lang-fr-short|Boléro}}、{{Small|{{ISBN|4-7837}}}}）は[[モーリス・ラヴェル|ラヴェル]]の[[バレエ]]曲<ref name=\"a\">{{Cite web|title=t}}</ref>。[[ファイル:X.jpg|thumb|説明[[リンク]]]]",
      '[[ラテン語]]の {{la|sal ammoniacum}}（{{仮リンク|アモン|en|Amun}}の塩）。{{要出典範囲|[[a|b]]と考える者もいる|date=2016-04}}。&alpha;星 &minus;33℃ &#8722;1',
      '{| class="wikitable"', '|-', '| 表のセル', '|}',
      '== 歴史 ==', '* 箇条書き[https://example.com 外部]', '=== 空の節 ===', '== 脚注 ==', '本文ではない', '[[Category:曲]]',
    ].join('\n');
    expect(wiki.wikitextToPlain(src)).toBe([
      'ボレロ（Boléro）はラヴェルのバレエ曲。',
      'ラテン語の sal ammoniacum（アモンの塩）。bと考える者もいる。α星 −33℃ −1',
      '== 歴史 ==', '箇条書き外部',
    ].join('\n'));
  });
});

describe('記事本文の取得', () => {
  it('50記事ずつまとめて問い合わせ、リダイレクトをたどり、2回目は手元の保存分を使う', async () => {
    const titles = Array.from({ length: 60 }, (_, i) => `記事${i}`);
    const fetchMock = vi.fn(async (url: string) => {
      const asked = new URL(url).searchParams.get('titles')!.split('|');
      const pages = asked.filter(t => t !== '記事1').map(t => t === '記事0'
        ? { title: '本当の記事', revisions: [{ slots: { main: { content: "'''本当'''の本文。" } } }] }
        : { title: t, revisions: [{ slots: { main: { content: `${t}の本文。` } } }] });
      pages.push({ title: '記事1', missing: true } as never);
      return new Response(JSON.stringify({ query: { redirects: asked.includes('記事0') ? [{ from: '記事0', to: '本当の記事' }] : [], pages } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = await wiki.articleTexts(titles, 100);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first[0]).toMatchObject({ title: '本当の記事', text: '本当の本文。' });
    expect(first[1]).toBeNull();
    expect(first[59]?.text).toBe('記事59の本文。');
    const again = await wiki.articleTexts(['記事0', '記事59'], 3, ['本文']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(again.map(a => a?.text)).toEqual(['本当の', '記事5']);
  });
});
