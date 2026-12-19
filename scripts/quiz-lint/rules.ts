// 作問リンタの検査規則。docs/QUESTION_GENERATION_PROMPT.md §11【2】と docs/QUESTION_AUTHORING.md の決定に対応する。
// 判定ではなく「直すか、理由を付けて除外するか」を人が決めるための候補を返す。
import type { IpadicFeatures, Tokenizer } from 'kuromoji';
import type { Question } from '../../shared/model';
import { parseReadingHints, speechParts, spokenText } from '../../shared/speech';

export type Level = 'error' | 'warning' | 'notice';
export type RuleId = 'comma' | 'length' | 'ending' | 'answerLeak' | 'particle' | 'renyou' | 'bracket' | 'stockPhrase' | 'stemOverlap' | 'speechReading';
export type Field = 'text' | 'reading';
export interface Finding { id: string; rule: RuleId; level: Level; field: Field; message: string }
/** 問題ID → 規則 → 除外の理由 */
export type Allowlist = Record<string, Partial<Record<RuleId, string>>>;
export type LintQuestion = Pick<Question, 'id' | 'text' | 'answer' | 'aliases'> & { reading?: string; readingHints?: string };

export const ruleIds: readonly RuleId[] = ['comma', 'length', 'ending', 'answerLeak', 'particle', 'renyou', 'bracket', 'stockPhrase', 'stemOverlap', 'speechReading'];
export const ruleNames: Record<RuleId, string> = {
  comma: '読点', length: '字数', ending: '文末', answerLeak: '答えの字面', particle: '助詞と疑問詞',
  renyou: '連用中止', bracket: '括弧', stockPhrase: '手垢述語', stemOverlap: '語幹重複', speechReading: '読み',
};
export const lengthRange = { min: 40, max: 75 } as const;

// 伏せ字は「〇〇」（読み指定 〇〇=まるまる）。「___」「ほにゃらら」は2026-12-20より前の旧形式。
const blankPrefixes = ['〇〇には答えが入ります。', 'まるまるには答えが入ります。', '___には答えが入ります。', 'ほにゃららには答えが入ります。'];
// 答えの一部であっても識別に効かない一般カテゴリ語（指示書X-1の注）。答えがこれだけの場合は対象外にしない。
const genericWords = [
  '共和国', '症候群', '方程式', 'アルゴリズム', 'データベース', 'アニメーション', 'システム', 'ネットワーク', 'プロトコル', 'バージョン',
  '山脈', '諸島', '半島', '海峡', '海岸', '平野', '盆地', '台地', '高原', '火山', '砂漠', '条約', '宣言', '協定', '同盟', '法則', '定理', '理論', '効果', '現象', '主義', '運動', '事件',
  '戦争', '革命', '制度', '方式', '政策', '会議', '王国', '帝国', '大学', '美術館', '博物館', '新聞', '神社', '公園', '国立', '州立', '問題', '状態',
  '言語', '学習', '探索', '圧縮', '情報', '文字', '画像', '動画', '意味', '歴史', '工学', '機械', '装置', '関数', '手法', '技術',
  '記号', '符号', '番組', '映画', '小説', '漫画', '作品', 'ゲーム', 'データ', 'モード', 'テスト', 'ページ', 'リンク', 'ボタン', 'モデル',
  'アニメ', 'シリーズ', 'マーク', '川', '山', '湖', '島', '湾', '城', '寺', '駅', '橋', '賞', '法', '病', '菌', '語', '派', '式', '型', '化', '論',
].sort((a, b) => b.length - a.length);
// 答えと重なっても手がかりにならない、ありふれた2〜3文字。
const commonFragments = new Set(['日本', '世界', '中国', '国際', '時代', '大会', '第一', '一般', 'アメリカ', 'イギリス', 'フランス']);
const conceptInWorkBracket = /(原理|効果|法則|主義|理論|定理|現象|症候群|仮説|方程式|概念|学派|運動|論)$/;
const stockPhrase = /知られ|親しまれ|有名/g;

const opening: Record<string, string> = { '「': '」', '『': '』', '（': '）', '(': ')' };

/** 「」『』（）() の内側（括弧自身を含む）を true にした、UTF-16単位のマスク */
export function quotedMask(text: string): boolean[] {
  const mask: boolean[] = new Array(text.length).fill(false);
  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (opening[c]) stack.push(opening[c]);
    if (stack.length) mask[i] = true;
    if (stack.length && c === stack[stack.length - 1]) stack.pop();
  }
  return mask;
}

function stripBlankPrefix(text: string): string {
  for (const p of blankPrefixes) if (text.startsWith(p)) return text.slice(p.length);
  return text;
}

/** 字数は読み上げ部分で数える：読み上げ用文章があればそれを使い、伏せ字の前置きと丸括弧の中身を除く。 */
export function spokenLength(q: Pick<LintQuestion, 'text' | 'reading'>): { field: Field; length: number } {
  const field: Field = q.reading?.trim() ? 'reading' : 'text';
  const source = field === 'reading' ? q.reading! : q.text;
  return { field, length: [...spokenText(stripBlankPrefix(source.trim()))].length };
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const cleanAnswer = (s: string) => normalize(s.replace(/[（(][^）)]*[）)]/g, '').replace(/[『』「」]/g, ''));

/** 一般カテゴリ語の部分を空白に置き換えた答えの中核。答え全体が一般語なら空白にしない。 */
function coreOf(answer: string): string {
  let core = answer;
  for (const g of genericWords) core = core.split(g).join(' '.repeat(g.length));
  return core.trim() ? core : answer;
}

// 漢字は2文字、カタカナ・英数字は4文字ずつ。長音・小書き仮名で始まる断片は語の途中なので除く。
function fragmentsOf(core: string): string[] {
  const out: string[] = [];
  for (const run of core.match(/\p{Script=Han}+|[\p{Script=Katakana}ー]+|[a-z0-9]+/gu) ?? []) {
    const chars = [...run];
    const size = /\p{Script=Han}/u.test(run) ? 2 : 4;
    for (let i = 0; i + size <= chars.length; i++) {
      const gram = chars.slice(i, i + size).join('');
      if (/^[ーァィゥェォッャュョヮヵヶ]/.test(gram) || commonFragments.has(gram) || genericWords.includes(gram)) continue;
      out.push(gram);
    }
  }
  return out;
}

/** 正解・別解そのもの、または答えの中核の断片（漢字2文字・カタカナ英数字4文字）が本文に出ている箇所 */
export function answerLeaks(text: string, q: Pick<LintQuestion, 'answer' | 'aliases'>): string[] {
  const body = normalize(stripBlankPrefix(text));
  const hits = new Set<string>();
  for (const variant of [q.answer, ...q.aliases].map(cleanAnswer).filter(Boolean)) {
    const chars = [...variant];
    if ((chars.length >= 2 || /\p{Script=Han}/u.test(variant)) && body.includes(variant)) hits.add(variant);
    for (const part of coreOf(variant).split(/\s+/).filter(Boolean)) {
      // 中核の語がそのまま出ていればその語を、なければ断片を報告する
      if ([...part].length >= 2 && part !== variant && body.includes(part) && fragmentsOf(part).length) hits.add(part);
      else for (const gram of fragmentsOf(part)) if (body.includes(gram)) hits.add(gram);
    }
  }
  // 長い一致に含まれる短い断片は省く
  return [...hits].filter(h => ![...hits].some(o => o !== h && o.includes(h)));
}

function endingProblems(text: string): string[] {
  const problems: string[] = [];
  const t = text.trim();
  if (!t.endsWith('でしょう？')) problems.push('「でしょう？」で終わっていません');
  if (t.includes('?')) problems.push('半角の「?」があります');
  if (/どこでしょう？$/.test(t)) problems.push('「どこでしょう」は使わず「何でしょう」にします');
  return problems;
}

function particleProblem(text: string): string | undefined {
  const m = text.trim().match(/([はを])[^はを、]*?(何|誰)(という)?でしょう？$/);
  if (!m) return;
  const [, particle, word, iu] = m;
  if (particle === 'を' && word === '何' && !iu) return '「〜を」で受けるなら「何というでしょう」です';
  if (particle === 'を' && word === '誰') return '「〜を」で受けて「誰でしょう」になっています';
  if (particle === 'は' && iu) return '「〜は」で受けるなら「何でしょう」です（略称・英訳などの定型は除外できます）';
}

function renyouStops(text: string, tokenizer: Tokenizer<IpadicFeatures>): string[] {
  const mask = quotedMask(text);
  const tokens = tokenizer.tokenize(text);
  const hits: string[] = [];
  for (let i = 0; i + 1 < tokens.length; i++) {
    const t = tokens[i], next = tokens[i + 1];
    if (next.surface_form !== '、' || mask[next.word_position - 1]) continue;
    if (!['動詞', '助動詞', '形容詞'].includes(t.pos) || !t.conjugated_form.startsWith('連用')) continue;
    const prev = tokens[i - 1];
    // 「第4部で、」「数学で、」のような名詞＋「で、」は場面・分野の限定なので除く。「有名で、」（形容動詞）は対象。
    if (t.surface_form === 'で' && t.pos === '助動詞' && prev?.pos_detail_1 !== '形容動詞語幹') continue;
    hits.push(`${prev?.surface_form ?? ''}${t.surface_form}、`);
  }
  return hits;
}

// 語幹重複（指示書B4'）：同じ漢字2文字・カタカナ4文字が2回以上出て、そのうち1回が後フリ（最後の読点より後）にあるもの。
function repeatedStems(text: string): string[] {
  const mask = quotedMask(text);
  let boundary = -1;
  for (let i = 0; i < text.length; i++) if (text[i] === '、' && !mask[i]) boundary = i;
  const counts = new Map<string, number>();
  const inTail = new Set<string>();
  for (const m of text.matchAll(/\p{Script=Han}+|[\p{Script=Katakana}ー]+/gu)) {
    if (mask[m.index!]) continue;
    const chars = [...m[0]];
    const size = /\p{Script=Han}/u.test(m[0]) ? 2 : 4;
    const seen = new Set<string>();
    for (let i = 0; i + size <= chars.length; i++) seen.add(chars.slice(i, i + size).join(''));
    for (const gram of seen) {
      counts.set(gram, (counts.get(gram) ?? 0) + 1);
      if (m.index! > boundary) inTail.add(gram);
    }
  }
  return [...counts].filter(([gram, n]) => n >= 2 && inTail.has(gram) && !commonFragments.has(gram)).map(([gram]) => gram);
}

// 音声合成が読み誤りやすい語。単独の形態素として現れたときだけ候補にする。
const ambiguousWords = new Set(['表', '方', '上手', '下手', '今日', '明日', '昨日', '一日', '生物', '人気', '大家', '市場', '最中', '風車', '目下', '心中', '寒気', '色紙', '礼拝', '末期', '分別', '見物', '工夫', '大事', '後世', '仮名', '一行', '上方', '国境', '黒子', '生花', '日向', '十分', '一時', '追従', '白夜', '分泌', '目途', '役所', '遊説', '頭数', '施行', '重複', '早急', '口腔', '開眼', '細目', '辛子', '流布']);
/** 読み指定・読み上げ用文章で覆われていない、英単語・読みの割れる語・辞書にない漢字語を返す。 */
export function readingCandidates(q: Pick<LintQuestion, 'text' | 'reading' | 'readingHints'>, tokenizer: Tokenizer<IpadicFeatures>): string[] {
  const parts = speechParts(q.reading?.trim() ? q.reading : q.text, parseReadingHints(q.readingHints ?? '').hints);
  const found = new Set<string>();
  for (const part of parts.filter(p => !p.reading)) {
    if (part.text.includes('〇〇')) found.add('〇〇');
    for (const m of part.text.matchAll(/[A-Za-z][A-Za-z'’.-]*[A-Za-z]/g)) if (/[a-z]/.test(m[0])) found.add(m[0]);
    for (const t of tokenizer.tokenize(part.text)) {
      if (!/\p{Script=Han}/u.test(t.surface_form)) continue;
      if (ambiguousWords.has(t.surface_form) || t.word_type === 'UNKNOWN' || !t.reading || t.reading === '*') found.add(t.surface_form);
    }
  }
  return [...found];
}

export function lintQuestion(q: LintQuestion, tokenizer: Tokenizer<IpadicFeatures>): Finding[] {
  const findings: Finding[] = [];
  const push = (rule: RuleId, level: Level, field: Field, message: string) => findings.push({ id: q.id, rule, level, field, message });
  const fields: [Field, string][] = [['text', q.text]];
  if (q.reading?.trim()) fields.push(['reading', q.reading]);

  // 出荷停止
  const mask = quotedMask(q.text);
  let commas = 0;
  for (let i = 0; i < q.text.length; i++) if (q.text[i] === '、' && !mask[i]) commas++;
  if (commas >= 2) push('comma', 'error', 'text', `「」『』（）の外の読点が${commas}個あります（原則1個。3項目以上の列挙なら理由を付けて除外）`);
  const { field, length } = spokenLength(q);
  if (length < lengthRange.min || length > lengthRange.max) push('length', 'error', field, `読み上げ部分が${length}字です（${lengthRange.min}〜${lengthRange.max}字）`);
  for (const [f, text] of fields) {
    const problems = endingProblems(text);
    if (problems.length) push('ending', 'error', f, problems.join('／'));
    const leaks = answerLeaks(text, q);
    if (leaks.length) push('answerLeak', 'error', f, `正解・別解の字面が出ています：${leaks.map(l => `「${l}」`).join('')}`);
  }

  // 警告・注意
  const particle = particleProblem(q.text);
  if (particle) push('particle', 'warning', 'text', particle);
  const stops = renyouStops(q.text, tokenizer);
  if (stops.length) push('renyou', 'warning', 'text', `連用中止があります：${stops.map(s => `「${s}」`).join('')}（まず連体形にし、違和感がある場合だけ残す）`);
  const concepts = [...q.text.matchAll(/『([^』]+)』/g)].map(m => m[1]).filter(s => conceptInWorkBracket.test(s));
  if (concepts.length) push('bracket', 'warning', 'text', `概念名に『』が使われている可能性があります：${concepts.map(c => `『${c}』`).join('')}（作品名でなければ「」）`);
  const phrases = q.text.match(stockPhrase) ?? [];
  if (phrases.length) push('stockPhrase', phrases.length >= 2 ? 'warning' : 'notice', 'text', `「知られる・親しまれる・有名」が${phrases.length}回あります（連体形で直接つなげないか確認）`);
  const stems = repeatedStems(q.text);
  if (stems.length) push('stemOverlap', 'warning', 'text', `同じ語幹が繰り返されています：${stems.map(s => `「${s}」`).join('')}`);
  const readings = readingCandidates(q, tokenizer);
  if (readings.length) push('speechReading', 'warning', q.reading?.trim() ? 'reading' : 'text', `読み誤りやすい語があります：${readings.map(r => `「${r}」`).join('')}（読み指定に「語=読み」を加える。既定の読みで正しければ理由を付けて除外）`);
  return findings;
}

export interface LintResult { findings: Finding[]; allowed: Finding[]; unusedAllows: { id: string; rule: string }[] }

export function applyAllowlist(findings: Finding[], allow: Allowlist, ids: Set<string>): LintResult {
  const used = new Set<string>();
  const kept: Finding[] = [], allowed: Finding[] = [];
  for (const f of findings) {
    if (allow[f.id]?.[f.rule]) { allowed.push(f); used.add(`${f.id}\u0000${f.rule}`); } else kept.push(f);
  }
  const unusedAllows = Object.entries(allow).flatMap(([id, rules]) => Object.keys(rules)
    .filter(rule => !used.has(`${id}\u0000${rule}`)).map(rule => ({ id, rule: ids.has(id) ? rule : `${rule}（該当する問題IDなし）` })));
  return { findings: kept, allowed, unusedAllows };
}

export function parseAllowlist(json: unknown): { allow: Allowlist; errors: string[] } {
  const errors: string[] = [];
  const allow: Allowlist = {};
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { allow, errors: ['除外ファイルは { "問題ID": { "規則": "理由" } } の形にしてください'] };
  for (const [id, rules] of Object.entries(json)) {
    if (!rules || typeof rules !== 'object' || Array.isArray(rules)) { errors.push(`${id}: 規則と理由の組にしてください`); continue; }
    for (const [rule, reason] of Object.entries(rules)) {
      if (!ruleIds.includes(rule as RuleId)) errors.push(`${id}: 不明な規則「${rule}」（${ruleIds.join(', ')}）`);
      else if (typeof reason !== 'string' || !reason.trim()) errors.push(`${id}.${rule}: 除外の理由を書いてください`);
      else (allow[id] ??= {})[rule as RuleId] = reason;
    }
  }
  return { allow, errors };
}
