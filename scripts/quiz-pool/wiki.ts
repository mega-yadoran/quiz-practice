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

// ウィキ記法の {{…}} [[…]] {|…|} は入れ子になるので、対応する閉じ括弧まで読み進めて置き換える
function replaceNested(text: string, open: string, close: string, replace: (inner: string) => string): string {
  let out = '';
  for (let i = 0; i < text.length;) {
    if (!text.startsWith(open, i)) { out += text[i++]; continue; }
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (text.startsWith(open, j)) { depth++; j += open.length - 1; }
      else if (text.startsWith(close, j)) { depth--; j += close.length - 1; if (!depth) break; }
    }
    if (depth) { out += text.slice(i); break; } // 閉じていない括弧はそのまま残す
    out += replace(text.slice(i + open.length, j + 1 - close.length));
    i = j + 1;
  }
  return out;
}

// 本文の語を引数に持つテンプレート（{{lang|en|Text}}、{{仮リンク|…}} など）はその語を残し、ほか（情報欄・注記など）は消す
// 引数は一番外側の | だけで区切る（[[a|b]] や入れ子の {{…}} の中の | では区切らない）
function splitTop(inner: string): string[] {
  const out = [''];
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const two = inner.slice(i, i + 2);
    if (two === '{{' || two === '[[') { depth++; out[out.length - 1] += two; i++; continue; }
    if ((two === '}}' || two === ']]') && depth > 0) { depth--; out[out.length - 1] += two; i++; continue; }
    if (inner[i] === '|' && !depth) out.push(''); else out[out.length - 1] += inner[i];
  }
  return out.map(a => a.trim());
}
// {{la|sal ammoniacum}} のように言語コードを名前にするテンプレート。sfn・efn などは言語名にならないので除かれる
const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });
function isLanguageCode(name: string): boolean {
  if (!/^[a-z]{2,3}(-[a-z]{2,8})?$/.test(name)) return false;
  try { return languageNames.of(name) !== undefined; } catch { return false; }
}
function templateText(inner: string): string {
  const kept = templateArg(inner);
  return kept.includes('{{') ? replaceNested(kept, '{{', '}}', templateText) : kept;
}
function templateArg(inner: string): string {
  const [rawName, ...args] = splitTop(inner);
  const name = rawName.toLowerCase().replace(/_/g, ' ');
  const positional = args.filter(a => !/^[^=]+=/.test(a));
  if (name === 'ruby') return positional[0] ?? '';
  if (/^(lang|llang|lang-[a-z-]+|small|smaller|larger|nowrap|nobr|resize|font|color|transl)$/.test(name) || isLanguageCode(name)) return positional.at(-1) ?? '';
  if (/^(仮リンク|illm|ill2|interlanguage link)$/.test(name)) return positional[0] ?? '';
  if (/範囲$/.test(name)) return (args.find(a => a.startsWith('1=')) ?? positional.at(-1) ?? '').replace(/^1=/, '');
  return '';
}

// 記事本文によく出る文字参照（&alpha; &minus; など）。数値参照（&#8722;）は別に戻す
const greek = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'.split(' ');
const entities: Record<string, string> = {
  nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  minus: '−', ndash: '–', mdash: '—', hellip: '…', middot: '·', sdot: '⋅', bull: '•', times: '×', divide: '÷', plusmn: '±',
  deg: '°', prime: '′', Prime: '″', permil: '‰', micro: 'µ', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾',
  le: '≤', ge: '≥', ne: '≠', equiv: '≡', asymp: '≈', prop: '∝', infin: '∞', sum: '∑', prod: '∏', radic: '√', int: '∫', part: '∂', nabla: '∇',
  and: '∧', or: '∨', not: '¬', isin: '∈', notin: '∉', sub: '⊂', sup: '⊃', sube: '⊆', supe: '⊇', cap: '∩', cup: '∪', empty: '∅', forall: '∀', exist: '∃',
  lang: '⟨', rang: '⟩', larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', lArr: '⇐', rArr: '⇒', hArr: '⇔',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', sect: '§', para: '¶', dagger: '†', Dagger: '‡',
  ...Object.fromEntries(greek.flatMap((g, i) => {
    const lower = String.fromCodePoint(0x3b1 + i);
    return g === 'sigmaf' ? [[g, 'ς']] : [[g, lower], [g[0].toUpperCase() + g.slice(1), lower.toUpperCase()]];
  })),
};

const tailSections =/^(脚注|注釈|出典|参考文献|関連項目|外部リンク|関連文献|参考資料|脚注・出典|注釈・出典)$/;
const isHeading = (line: string) => /^=+ .* =+$/.test(line);
const headingLevel = (line: string) => line.indexOf(' ');

/** ウィキ記法の本文を、TextExtracts の explaintext に近いプレーンテキストにする（見出しは「== 見出し ==」、段落は改行区切り）。 */
export function wikitextToPlain(source: string): string {
  let t = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<(gallery|references|math|syntaxhighlight|source|score|timeline|imagemap|mapframe)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<references[^>]*\/>/gi, '');
  t = replaceNested(t, '{|', '|}', () => '');
  t = replaceNested(t, '{{', '}}', templateText);
  t = replaceNested(t, '[[', ']]', inner => {
    if (/^\s*:?\s*(file|image|ファイル|画像|category|カテゴリ|media):/i.test(inner)) return '';
    const parts = inner.split('|');
    return parts.length > 1 ? parts.slice(1).join('|') : parts[0].replace(/^:/, '').replace(/#.*$/, '');
  });
  t = t
    .replace(/\[(?:https?:)?\/\/[^\s\]]+\s*([^\]]*)\]/g, '$1')
    .replace(/'{2,}/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, name: string) => {
      if (name[0] === '#') { const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1)); return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m; }
      return entities[name] ?? m;
    })
    .replace(/__[A-Z]+__/g, '');
  const lines: string[] = [];
  for (const raw of t.split('\n')) {
    const heading = raw.match(/^(=+)\s*(.*?)\s*\1\s*$/);
    if (heading) {
      if (heading[1].length <= 2 && tailSections.test(heading[2])) break; // 脚注・出典などより後は本文ではない
      lines.push(`${heading[1]} ${heading[2]} ${heading[1]}`);
      continue;
    }
    // 箇条書きの記号、消したテンプレートの跡の空の括弧、表の残りを除く
    const line = raw.replace(/^[*#:;]+\s*/, '').replace(/[ \t]+/g, ' ')
      .replace(/([（(〈])\s*[、，,;；]\s*/g, '$1').replace(/\s*[、，,;；]\s*([）)〉])/g, '$1')
      .replace(/（\s*）|\(\s*\)|〈\s*〉/g, '').trim();
    if (line && !line.startsWith('|') && !line.startsWith('!')) lines.push(line);
  }
  // 中身のない見出し（表だけの節など）は落とす。後ろから見て、次が同じか上の階層の見出し・末尾なら空
  const kept: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const next = kept[0];
    if (isHeading(lines[i]) && (next === undefined || isHeading(next) && headingLevel(next) <= headingLevel(lines[i]))) continue;
    kept.unshift(lines[i]);
  }
  return kept.join('\n');
}

const articleCacheFile = path.join(dataDir, 'article-cache.json');
const articleCacheDays = 7;
// 記法のままの本文を保存し、読むたびに変換する（変換を直したときに取り直さなくて済む）
type ArticleCache = Record<string, { title: string | null; wikitext: string; fetched: string }>;
function loadArticleCache(): ArticleCache {
  try { return JSON.parse(fs.readFileSync(articleCacheFile, 'utf8')) as ArticleCache; } catch { return {}; }
}
function saveArticleCache(c: ArticleCache, oldest: number) {
  for (const [k, v] of Object.entries(c)) if (Date.parse(v.fetched) < oldest) delete c[k];
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(articleCacheFile, JSON.stringify(c));
}
const articleUrl = (title: string) => `https://ja.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`;

type RevisionsResponse = {
  continue?: Record<string, string>;
  query?: {
    normalized?: { from: string; to: string }[];
    redirects?: { from: string; to: string }[];
    pages?: { title: string; missing?: boolean; invalid?: boolean; revisions?: { slots?: { main?: { content?: string } } }[] }[];
  };
} | null;

/**
 * 作問の事実確認用に、記事本文（プレーンテキスト）を入力の順に返す。記事がなければ null。
 * プレーンテキストの本文（prop=extracts）は1回1記事しか取れず、続けて送ると429で40〜60秒待たされる（100記事で138回・約9分）。
 * そこでウィキ記法の本文（prop=revisions）を50記事ずつまとめて引き（100記事で2回・約7秒）、手元でプレーンテキストにする。
 * 取得した本文は .wrangler/quiz-data/article-cache.json に7日間保存し、同じ記事を読み直すときは問い合わせない。
 */
export async function articleTexts(titles: string[], maxChars = 6000, keywords: string[] = [], now = new Date()) {
  const cache = loadArticleCache();
  const oldest = now.getTime() - articleCacheDays * 86400000;
  const todo = [...new Set(titles)].filter(t => !(t in cache && Date.parse(cache[t].fetched) >= oldest));
  for (let i = 0; i < todo.length; i += 50) {
    const batch = todo.slice(i, i + 50);
    const contents = new Map<string, string>();
    const normalized = new Map<string, string>();
    const redirects = new Map<string, string>();
    let cont: Record<string, string> | undefined = {};
    while (cont) {
      const url = 'https://ja.wikipedia.org/w/api.php?' + new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2', redirects: '1', prop: 'revisions', rvprop: 'content', rvslots: 'main', titles: batch.join('|'), ...cont,
      });
      const data = await getJson(url) as RevisionsResponse;
      for (const n of data?.query?.normalized ?? []) normalized.set(n.from, n.to);
      for (const r of data?.query?.redirects ?? []) redirects.set(r.from, r.to);
      for (const p of data?.query?.pages ?? []) {
        const content = p.revisions?.[0]?.slots?.main?.content;
        if (content !== undefined) contents.set(p.title, content);
      }
      cont = data?.continue;
    }
    const fetched = now.toISOString();
    for (const name of batch) {
      const n = normalized.get(name) ?? name;
      const target = redirects.get(n) ?? n;
      const content = contents.get(target);
      cache[name] = content ? { title: target, wikitext: content, fetched } : { title: null, wikitext: '', fetched };
    }
  }
  if (todo.length) saveArticleCache(cache, oldest);
  return titles.map(t => {
    const c = cache[t];
    const text = c?.title && c.wikitext ? wikitextToPlain(c.wikitext) : '';
    return c?.title && text ? { title: c.title, url: articleUrl(c.title), text: pickText(text, maxChars, keywords) } : null;
  });
}
