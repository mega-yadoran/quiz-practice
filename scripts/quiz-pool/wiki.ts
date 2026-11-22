/// <reference types="node" />
// 日本語版Wikipediaの記事の有無と閲覧数を、答えの知名度の目安として取得する。
// 送るのは答えの語（記事名）だけ。結果は .wrangler/quiz-data/wiki-cache.json に保存して再利用する。
import fs from 'node:fs';
import path from 'node:path';

const userAgent = 'quiz-practice-answer-pool/0.1 (personal study tool)';
export const dataDir = process.env.QUIZ_DATA_DIR ?? path.join('.wrangler', 'quiz-data');
const cacheFile = path.join(dataDir, 'wiki-cache.json');

export interface WikiInfo {
  /** 解決した記事名。見つからなければ null */
  title: string | null;
  disambiguation: boolean;
  /** 直近12か月の月間閲覧数の中央値（大会・訃報などの一時的な増加をならす） */
  monthlyViews: number | null;
}

type Cache = { titles: Record<string, { title: string | null; disambiguation: boolean }>; views: Record<string, number | null>; period: string };

/** 直近の完了した12か月（例：2026-11-22 なら 2025-11〜2026-10） */
export function lastTwelveMonths(today = new Date()): { start: string; end: string } {
  const end = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 11, 1));
  const fmt = (d: Date) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
  return { start: fmt(start), end: fmt(end) };
}

function loadCache(period: string): Cache {
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Cache;
    return c.period === period ? c : { titles: c.titles ?? {}, views: {}, period };
  } catch { return { titles: {}, views: {}, period }; }
}
function saveCache(c: Cache) {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(c));
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { headers: { 'User-Agent': userAgent, 'Api-User-Agent': userAgent } });
    } catch (err) {
      // 接続の切断などは待って再試行する
      if (attempt >= 6) throw err;
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (res.status === 404) return null;
    if (res.ok) return res.json();
    if (attempt >= 6 || ![429, 500, 502, 503, 504].includes(res.status)) throw new Error(`Wikipediaへの問い合わせに失敗しました（${res.status}）`);
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt);
  }
}

/** 答えの表記から記事名として試す語を作る（『』と丸括弧の読みを外す） */
export function titleCandidates(answer: string, aliases: string[] = []): string[] {
  const clean = (s: string) => s.replace(/[『』「」]/g, '').replace(/[（(][^）)]*[）)]/g, '').trim();
  return [...new Set([answer, ...aliases].map(clean).filter(s => s && !/^[\p{Script=Hiragana}ー・\s]+$/u.test(s)))];
}

async function resolveTitles(names: string[], cache: Cache): Promise<void> {
  const todo = names.filter(n => !(n in cache.titles));
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'pageprops', ppprop: 'disambiguation', titles: batch.join('|'),
    });
    const data = await getJson(url) as { query?: { normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[]; pages?: { title: string; missing?: boolean; invalid?: boolean; pageprops?: { disambiguation?: string } }[] } };
    const q = data?.query ?? {};
    const follow = (name: string) => {
      let t = q.normalized?.find(n => n.from === name)?.to ?? name;
      t = q.redirects?.find(r => r.from === t)?.to ?? t;
      return t;
    };
    for (const name of batch) {
      const target = follow(name);
      const page = q.pages?.find(p => p.title === target);
      cache.titles[name] = page && !page.missing && !page.invalid
        ? { title: page.title, disambiguation: page.pageprops?.disambiguation !== undefined }
        : { title: null, disambiguation: false };
    }
    await sleep(1000);
  }
}

async function fetchViews(titles: string[], cache: Cache): Promise<void> {
  const { start, end } = lastTwelveMonths();
  const todo = [...new Set(titles)].filter(t => !(t in cache.views));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const title = todo[next++];
      const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/ja.wikipedia/all-access/user/${encodeURIComponent(title.replace(/ /g, '_'))}/monthly/${start}/${end}`;
      const data = await getJson(url) as { items?: { views: number }[] } | null;
      const views = (data?.items ?? []).map(i => i.views).sort((a, b) => a - b);
      // 記事が新しく12か月分ない場合は、ない月を0として扱う
      while (views.length && views.length < 12) views.unshift(0);
      cache.views[title] = views.length ? (views[5] + views[6]) / 2 : null;
      if (next % 100 === 0) saveCache(cache);
      await sleep(200);
    }
  };
  await Promise.all(Array.from({ length: 2 }, worker));
}

/** 答えごとに記事と閲覧数を引く。曖昧さ回避ページは閲覧数を使わない。 */
export async function lookupAnswers(items: { answer: string; aliases?: string[]; wikiTitle?: string }[]): Promise<WikiInfo[]> {
  const { start, end } = lastTwelveMonths();
  const cache = loadCache(`${start}-${end}`);
  const candidates = items.map(i => i.wikiTitle ? [i.wikiTitle] : titleCandidates(i.answer, i.aliases));
  try {
    // まず答えの表記だけを引き、記事がない答えだけ別解の表記も試す
    await resolveTitles(candidates.map(list => list[0]).filter(Boolean), cache);
    await resolveTitles(candidates.filter(list => !cache.titles[list[0]]?.title || cache.titles[list[0]]?.disambiguation).flatMap(list => list.slice(1)), cache);
    const chosen = candidates.map(list => list.map(n => cache.titles[n]).find(t => t?.title && !t.disambiguation) ?? list.map(n => cache.titles[n]).find(t => t?.title) ?? null);
    await fetchViews(chosen.filter(c => c?.title && !c.disambiguation).map(c => c!.title!), cache);
    return chosen.map(c => ({
      title: c?.title ?? null,
      disambiguation: c?.disambiguation ?? false,
      monthlyViews: c?.title && !c.disambiguation ? cache.views[c.title] ?? null : null,
    }));
  } finally {
    saveCache(cache);
  }
}

/** 作問の事実確認用に、記事本文（プレーンテキスト）を取得する。 */
export async function articleText(title: string, maxChars = 6000): Promise<{ title: string; url: string; text: string } | null> {
  const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'extracts', explaintext: '1', titles: title,
  });
  const data = await getJson(url) as { query?: { pages?: { title: string; missing?: boolean; extract?: string }[] } } | null;
  const page = data?.query?.pages?.[0];
  if (!page || page.missing || !page.extract) return null;
  return { title: page.title, url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`, text: page.extract.slice(0, maxChars) };
}
