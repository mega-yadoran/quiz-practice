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
  /** 直近60日の日別閲覧数の中央値×30（月間相当。大会・訃報などの一時的な増加をならす） */
  monthlyViews: number | null;
}

type Cache = { titles: Record<string, { title: string | null; disambiguation: boolean }>; views: Record<string, number | null>; period: string };

/** 閲覧数の集計期間の名前。キャッシュは月が変わったら取り直す（例：2026-11-22 なら "daily60-202611"） */
export function viewsPeriod(today = new Date()): string {
  return `daily60-${today.getUTCFullYear()}${String(today.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 日別閲覧数（null はその日の閲覧なし・未集計）から月間相当の値を作る：日別の中央値×30 */
export function monthlyFromDaily(daily: Record<string, number | null>): number | null {
  const v = Object.values(daily).map(x => x ?? 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return (v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2) * 30;
}

/** 問い合わせの回数と、制限（429など）による再試行の記録。CLIが最後に表示する */
export const wikiStats = { requests: 0, retries: 0, waitedMs: 0 };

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
async function retryWait(ms: number, why: string, attempt: number) {
  wikiStats.retries++;
  wikiStats.waitedMs += ms;
  console.error(`Wikipedia: ${why}のため${Math.round(ms / 1000)}秒待って再試行します（${attempt + 1}回目）`);
  await sleep(ms);
}
async function getJson(url: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    wikiStats.requests++;
    try {
      res = await fetch(url, { headers: { 'User-Agent': userAgent, 'Api-User-Agent': userAgent } });
    } catch (err) {
      // 接続の切断などは待って再試行する
      if (attempt >= 6) throw err;
      await retryWait(2000 * 2 ** attempt, '接続エラー', attempt);
      continue;
    }
    if (res.status === 404) return null;
    if (res.ok) return res.json();
    if (attempt >= 6 || ![429, 500, 502, 503, 504].includes(res.status)) throw new Error(`Wikipediaへの問い合わせに失敗しました（${res.status}）`);
    const retryAfter = Number(res.headers.get('retry-after'));
    await retryWait(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * 2 ** attempt, `応答${res.status}`, attempt);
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
    await sleep(300);
  }
}

// 記事ごとの閲覧数API（wikimedia.org/api/rest_v1）は連続して送ると429で約40秒待たされるため、
// 記事名の確認と同じ api.php の prop=pageviews で50件ずつまとめて引く（1回の応答は数件ずつ、続きは continue で取る）
async function fetchViews(titles: string[], cache: Cache): Promise<void> {
  const todo = [...new Set(titles)].filter(t => !(t in cache.views));
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const daily: Record<string, Record<string, number | null>> = {};
    let cont: Record<string, string> | undefined = {};
    while (cont) {
      const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2', prop: 'pageviews', pvipdays: '60', titles: batch.join('|'), ...cont,
      });
      const data = await getJson(url) as { continue?: Record<string, string>; query?: { pages?: { title: string; pageviews?: Record<string, number | null> }[] } } | null;
      for (const p of data?.query?.pages ?? []) if (p.pageviews) daily[p.title] = { ...daily[p.title], ...p.pageviews };
      cont = data?.continue;
    }
    for (const t of batch) cache.views[t] = daily[t] ? monthlyFromDaily(daily[t]) : null;
    saveCache(cache);
  }
}

/** 答えごとに記事と閲覧数を引く。曖昧さ回避ページは閲覧数を使わない。 */
export async function lookupAnswers(items: { answer: string; aliases?: string[]; wikiTitle?: string }[]): Promise<WikiInfo[]> {
  const cache = loadCache(viewsPeriod());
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

/**
 * 記事から出ているリンク先（標準名前空間の記事名）を、元の記事名（リダイレクト解決後）ごとに返す。
 * 50記事ずつまとめて引き、続きは continue で取る（1回の応答は全記事合わせて最大500リンク）。
 */
export async function linksOf(titles: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < titles.length; i += 50) {
    const batch = titles.slice(i, i + 50);
    let cont: Record<string, string> | undefined = {};
    while (cont) {
      const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'links', plnamespace: '0', pllimit: 'max', titles: batch.join('|'), ...cont,
      });
      const data = await getJson(url) as { continue?: Record<string, string>; query?: { pages?: { title: string; missing?: boolean; links?: { title: string }[] }[] } } | null;
      for (const p of data?.query?.pages ?? []) {
        if (p.missing) continue;
        out.set(p.title, [...(out.get(p.title) ?? []), ...(p.links ?? []).map(l => l.title)]);
      }
      cont = data?.continue;
    }
  }
  return out;
}

/** 芋づる式の候補から外す記事名（年号・日付・世紀・一覧・数字だけ） */
export function isGenericTitle(title: string): boolean {
  return /^\d+(年|年代|世紀)|^\d+月\d+日$|一覧|^[\d０-９]+$|\(識別子\)$|^コトバンク$/.test(title);
}

/**
 * 本文から読む部分を選ぶ。keywords がなければ先頭から maxChars 字。
 * keywords があれば、冒頭の段落（記事の要約）と、どれかの語を含む段落だけを順に並べる（読む量を減らす）。
 */
export function pickText(text: string, maxChars: number, keywords: string[] = []): string {
  const words = keywords.map(k => k.trim().toLowerCase()).filter(Boolean);
  if (!words.length) return text.slice(0, maxChars);
  const paragraphs = text.split('\n').map(p => p.trim()).filter(Boolean);
  const lead = paragraphs.findIndex(p => !/^=+ .* =+$/.test(p));
  const picked = paragraphs.filter((p, i) => i === lead || words.some(w => p.toLowerCase().includes(w)));
  return picked.join('\n…\n').slice(0, maxChars);
}

/** 作問の事実確認用に、記事本文（プレーンテキスト）を取得する。 */
export async function articleText(title: string, maxChars = 6000, keywords: string[] = []): Promise<{ title: string; url: string; text: string } | null> {
  const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'extracts', explaintext: '1', titles: title,
  });
  const data = await getJson(url) as { query?: { pages?: { title: string; missing?: boolean; extract?: string }[] } } | null;
  const page = data?.query?.pages?.[0];
  if (!page || page.missing || !page.extract) return null;
  return { title: page.title, url: `https://ja.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, '_'))}`, text: pickText(page.extract, maxChars, keywords) };
}

/** 複数の記事を並行して取得する（全文の取得は1回1記事に限られるため）。結果は入力の順に返す。 */
export async function articleTexts(titles: string[], maxChars = 6000, keywords: string[] = [], concurrency = 4) {
  const out: Awaited<ReturnType<typeof articleText>>[] = new Array(titles.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < titles.length) {
      const i = next++;
      out[i] = await articleText(titles[i], maxChars, keywords);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, titles.length) }, worker));
  return out;
}
