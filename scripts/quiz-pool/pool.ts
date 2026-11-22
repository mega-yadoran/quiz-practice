// 答え候補の選定（作問ガイド「答えの選び方」）。過去問は答えとジャンルだけを使い、問題文は扱わない。
import type { Question } from '../../shared/model';

export type AnswerType = '人物' | '作品' | '用語' | 'その他';
export type Level = 'easy' | 'standard' | 'hard';
export const levelNames: Record<Level, string> = { easy: '易しめ', standard: 'abc程度', hard: '難しめ' };

/** 手元の問題集から取り出した答え。問題文は持たない。 */
export interface IndexEntry { answer: string; aliases: string[]; major: string; minor: string; type: AnswerType; source: string }
export interface Candidate { answer: string; aliases?: string[]; major: string; minor: string; type?: AnswerType; wikiTitle?: string; hook?: string }
export interface Thresholds {
  overall: Band; byMajor: Record<string, Band>; sampleSize: number; period: string;
  /** 大ジャンルごとの閲覧数（昇順）。ジャンル内順位の計算に使う */
  samples?: Record<string, number[]>;
}
/** abcの答えの月間相当の閲覧数（直近60日の日別中央値×30）の25%点と75%点 */
export interface Band { p25: number; p75: number; n: number }
export interface Checked extends Candidate {
  type: AnswerType; wikiArticle: string | null; monthlyViews: number | null; level: Level | null;
  /** abcの同じ大ジャンル（30件未満なら全体）の中で、閲覧数が下から何%の位置か */
  percentile: number | null;
  /** 指定の難易度に合わせるための前フリの調整（deeper: 深い手がかりから問う／easier: 易しい手がかりで問う／null: 調整不要） */
  clue: 'deeper' | 'easier' | null;
  status: 'ok' | 'rejected'; reasons: string[];
}

export function inferType(q: Pick<Question, 'text' | 'answer'>): AnswerType {
  if (/^『/.test(q.answer.trim())) return '作品';
  if (/誰でしょう？?$/.test(q.text.trim())) return '人物';
  if (/何という(?:でしょう)?？?$/.test(q.text.trim())) return '用語';
  return 'その他';
}

/** 答えの同一判定用。表記ゆれ（全角半角・大小文字・括弧・中黒・空白）を吸収する。 */
export function answerKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[（(][^）)]*[）)]/g, '').replace(/[『』「」・･\s]/g, '');
}

export function buildIndex(questions: Pick<Question, 'text' | 'answer' | 'aliases' | 'majorCategory' | 'minorCategory'>[], source: string): IndexEntry[] {
  return questions.map(q => ({
    answer: q.answer, aliases: q.aliases, major: q.majorCategory, minor: q.minorCategory, type: inferType(q), source,
  }));
}

/** 同じ出典の古い登録を置き換えて結合する */
export function mergeIndex(current: IndexEntry[], added: IndexEntry[], source: string): IndexEntry[] {
  return [...current.filter(e => e.source !== source), ...added];
}

export function bandOf(values: number[]): Band {
  const v = [...values].sort((a, b) => a - b);
  const at = (p: number) => v.length ? v[Math.floor(p * (v.length - 1))] : 0;
  return { p25: at(0.25), p75: at(0.75), n: v.length };
}

const ownBand = (major: string, t: Thresholds) => (t.byMajor[major]?.n ?? 0) >= 30;

/**
 * 大ジャンルごとに30件以上あればそのジャンルの分布、なければ全体の分布で判定する。
 * 閲覧数はジャンルで桁が違う（芸能は言葉の約20倍）ため、生の値ではなくジャンル内の位置で比べる。
 */
export function levelOf(views: number | null, major: string, t: Thresholds): Level | null {
  if (views == null) return null;
  const band = ownBand(major, t) ? t.byMajor[major] : t.overall;
  return views >= band.p75 ? 'easy' : views >= band.p25 ? 'standard' : 'hard';
}

export function percentileOf(views: number | null, major: string, t: Thresholds): number | null {
  if (views == null || !t.samples) return null;
  const v = ownBand(major, t) ? t.samples[major] : Object.values(t.samples).flat();
  if (!v?.length) return null;
  return Math.round(100 * v.filter(x => x < views).length / v.length);
}

/** Wikipediaに問い合わせなくても分かる除外理由（既出・候補内の重複・一覧にないジャンル・数字だけ）。候補ごとに返す */
export function localReasons(candidates: Candidate[], used: Set<string>, genres: Record<string, string[]>): string[][] {
  const seen = new Set<string>();
  return candidates.map(c => {
    const reasons: string[] = [];
    const keys = [c.answer, ...(c.aliases ?? [])].map(answerKey).filter(Boolean);
    if (keys.some(k => used.has(k))) reasons.push('既存の問題・問題集に同じ答えがある');
    if (keys.some(k => seen.has(k))) reasons.push('候補内で重複');
    keys.forEach(k => seen.add(k));
    if (!genres[c.major]?.includes(c.minor)) {
      reasons.push(`ジャンル「${c.major}／${c.minor}」が一覧にない（${genres[c.major] ? `${c.major}の小ジャンル: ${genres[c.major].join('、')}` : `大ジャンル: ${Object.keys(genres).join('、')}`}）`);
    }
    if (/^[\d０-９,，.．年月日万億兆%％]+$/.test(c.answer.trim())) reasons.push('数字だけの答え');
    return reasons;
  });
}

/**
 * 難易度ごとの答えの選び方（ジャンル内順位＝abcの同じ大ジャンルの答えの中で閲覧数が下から何%か）。
 * - range: 採用する範囲。閲覧数は「調べられた回数」で早押しでの答えやすさとはずれるため、極端な両端だけを外す。
 * - natural: 前フリを調整せずに書ける範囲。range 内でもここを外れた答えは、前フリの深さで難易度を合わせる
 *   （有名な答えは深い手がかりから、無名な答えは易しい手がかりから）。この調整は問題数の半分までにする。
 * - bins: 順位0〜25・25〜50・50〜75・75〜100%から選ぶ割合。abc程度はabcの分布そのもの（各25%）に合わせる。
 */
export const levelPolicy: Record<Level, { range: [number, number]; natural: [number, number]; bins: [number, number, number, number] }> = {
  easy: { range: [25, 100], natural: [75, 100], bins: [0, 0.2, 0.3, 0.5] },
  standard: { range: [5, 95], natural: [25, 75], bins: [0.25, 0.25, 0.25, 0.25] },
  hard: { range: [0, 75], natural: [0, 25], bins: [0.5, 0.3, 0.2, 0] },
};
const binOf = (percentile: number) => Math.min(3, Math.floor(percentile / 25));

/** その難易度で前フリの調整が要るか（deeper: 有名なので深い手がかりから問う／easier: 無名なので易しい手がかりで問う） */
export function clueAdjustment(percentile: number | null, target: Level): Checked['clue'] {
  if (percentile == null) return null;
  const [lo, hi] = levelPolicy[target].natural;
  return percentile > hi ? 'deeper' : percentile < lo ? 'easier' : null;
}

/** wiki が null の候補（手元の理由で除外済みのため問い合わせを省いたもの）は、記事・難易度の判定をしない */
export function checkCandidates(
  candidates: Candidate[],
  wiki: ({ title: string | null; disambiguation: boolean; monthlyViews: number | null } | null)[],
  used: Set<string>,
  thresholds: Thresholds,
  genres: Record<string, string[]>,
  target?: Level,
): Checked[] {
  const local = localReasons(candidates, used, genres);
  return candidates.map((c, i) => {
    const reasons = [...local[i]];
    const w = wiki[i] ?? { title: null, disambiguation: false, monthlyViews: null };
    if (wiki[i] && !w.title) reasons.push('Wikipediaに記事がない（知名度を測れない）');
    else if (w.disambiguation) reasons.push('曖昧さ回避ページ（wikiTitleで記事名を指定）');
    const percentile = percentileOf(w.monthlyViews, c.major, thresholds);
    if (target && percentile != null) {
      const [lo, hi] = levelPolicy[target].range;
      if (percentile > hi) reasons.push(`ジャンル内${percentile}%で、${levelNames[target]}には有名すぎる（採用は${lo}〜${hi}%）`);
      else if (percentile < lo) reasons.push(`ジャンル内${percentile}%で、${levelNames[target]}には無名すぎる（採用は${lo}〜${hi}%）`);
    }
    return {
      ...c, type: c.type ?? 'その他', wikiArticle: w.title, monthlyViews: w.monthlyViews,
      level: levelOf(w.monthlyViews, c.major, thresholds), percentile,
      clue: target ? clueAdjustment(percentile, target) : null,
      status: reasons.length ? 'rejected' : 'ok', reasons,
    };
  });
}

/**
 * 採用可能な候補からn件を選ぶ（入力順を優先度とみなす）。
 * 難易度の指定があれば、ジャンル内順位の区間ごとの割合（levelPolicy.bins）に近づけ、前フリの調整が要る答えは半分までにする。
 * そのうえで小ジャンルと答えの種類が偏らないようにする。
 */
export function selectDiverse(checked: Checked[], n: number, target?: Level): Checked[] {
  const pool = checked.filter(c => c.status === 'ok');
  const picked: Checked[] = [];
  const count = (key: (c: Checked) => string, value: string) => picked.filter(p => key(p) === value).length;
  const maxAdjusted = Math.floor(n / 2);
  // 区間の不足数（目標数 − 選んだ数）。大きいほど優先する
  const deficit = (c: Checked) => target && c.percentile != null
    ? levelPolicy[target].bins[binOf(c.percentile)] * n - picked.filter(p => p.percentile != null && binOf(p.percentile) === binOf(c.percentile!)).length
    : 0;
  while (picked.length < n) {
    const adjusted = picked.filter(p => p.clue).length;
    const rest = pool.filter(c => !picked.includes(c) && (!c.clue || adjusted < maxAdjusted));
    if (!rest.length) break;
    // 不足している区間 → 選択済みの数が少ない小ジャンル → 少ない答えの種類 → 入力順
    rest.sort((a, b) => deficit(b) - deficit(a)
      || count(c => c.minor, a.minor) - count(c => c.minor, b.minor)
      || count(c => c.type, a.type) - count(c => c.type, b.type)
      || pool.indexOf(a) - pool.indexOf(b));
    picked.push(rest[0]);
  }
  return picked;
}

/** 範囲内の順位か（examples --level で、その難易度で使う答えの見本を選ぶ） */
export function inLevelRange(percentile: number | null, target: Level): boolean {
  if (percentile == null) return false;
  const [lo, hi] = levelPolicy[target].range;
  return percentile >= lo && percentile <= hi;
}
