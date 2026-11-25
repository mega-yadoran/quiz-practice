import { z } from 'zod';

export const speechRequestSchema = z.object({ attemptId: z.string().min(1).max(100) });
export interface ReadingHint { term: string; reading: string }
export interface SpeechConfig { provider: 'browser' | 'google'; configured: boolean; voice: string; dictionary: ReadingHint[] }

// Normalize only the spoken copy. Keep the stored/displayed question unchanged.
export function spokenText(text: string): string {
  let depth = 0;
  let result = '';
  for (const char of text) {
    if (char === '（' || char === '(') { depth++; continue; }
    if ((char === '）' || char === ')') && depth > 0) { depth--; continue; }
    if (depth === 0) result += char;
  }
  return result.trim();
}

// A reading is kana with Google's optional pitch marks: ^ starts a phrase, ! marks the down-step.
// Google accepts at most one ! per ^ phrase and only kanji/kana in the pronunciation.
const readingChars = /^[\p{Script=Hiragana}\p{Script=Katakana}ー^!]+$/u;
export function readingError(term: string, reading: string): string {
  if (!term) return '語が空です';
  if (term.length > 50) return `「${term}」が長すぎます（50文字まで）`;
  if (/[=＝|｜]/.test(term)) return `「${term}」に = や | は使えません`;
  if (!reading) return `「${term}」の読みが空です`;
  if (reading.length > 100) return `「${term}」の読みが長すぎます（100文字まで）`;
  if (!readingChars.test(reading)) return `「${term}」の読みはひらがな・カタカナ（アクセント記号 ^ ! を含む）で書いてください`;
  if (reading.split('^').some(phrase => (phrase.match(/!/g) ?? []).length > 1)) return `「${term}」のアクセントの ! は ^ ごとに1つまでです`;
  return '';
}
export function normalizeReading(reading: string): string {
  return reading.trim().replace(/＾/g, '^').replace(/！/g, '!');
}

export const dictionaryTermSchema = z.string().trim().min(1, '語を入力してください').max(50, '語は50文字までです').refine(t => !/[=＝|｜]/.test(t), '語に = や | は使えません');
export const dictionaryEntrySchema = z.object({ term: dictionaryTermSchema, reading: z.string().transform(normalizeReading) })
  .superRefine((e, ctx) => { const message = readingError(e.term, e.reading); if (message) ctx.addIssue({ code: 'custom', path: ['reading'], message }); });

// Per-question format: 表=ひょう|Babbage=バベッジ|箸=^は!し
export function parseReadingHints(raw: string): { hints: ReadingHint[]; errors: string[] } {
  const hints: ReadingHint[] = [];
  const errors: string[] = [];
  for (const item of raw.split(/[|｜]/).map(s => s.trim()).filter(Boolean)) {
    const at = item.search(/[=＝]/);
    if (at < 0) { errors.push(`「${item}」は「語=読み」の形で書いてください`); continue; }
    const term = item.slice(0, at).trim();
    const reading = normalizeReading(item.slice(at + 1));
    const error = readingError(term, reading);
    if (error) errors.push(error); else hints.push({ term, reading });
  }
  if (hints.length > 50) errors.push('読み指定は1問50語までです');
  return { hints, errors };
}
export function formatReadingHints(hints: ReadingHint[]): string {
  return hints.map(h => `${h.term}=${h.reading}`).join('|');
}

export interface SpeechPart { text: string; reading?: string }
// Question hints win over the shared dictionary; the longest term at each position wins.
export function speechParts(raw: string, hints: ReadingHint[] = [], dictionary: ReadingHint[] = []): SpeechPart[] {
  const text = spokenText(raw);
  const readings = new Map<string, string>();
  for (const h of [...dictionary, ...hints]) if (text.includes(h.term)) readings.set(h.term, h.reading);
  const terms = [...readings.keys()].sort((a, b) => b.length - a.length);
  const parts: SpeechPart[] = [];
  let plain = '';
  for (let i = 0; i < text.length;) {
    const term = terms.find(t => text.startsWith(t, i));
    if (!term) { plain += text[i++]; continue; }
    if (plain) { parts.push({ text: plain }); plain = ''; }
    parts.push({ text: term, reading: readings.get(term)! });
    i += term.length;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}
// Browser voices have no reading markup: speak the kana and drop the pitch marks.
export function plainSpeech(parts: SpeechPart[]): string {
  return parts.map(p => p.reading ? p.reading.replace(/[\^!]/g, '') : p.text).join('');
}
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
export function ssmlSpeech(parts: SpeechPart[]): string {
  return '<speak>' + parts.map(p => p.reading
    ? `<phoneme alphabet="yomigana" ph="${escapeXml(p.reading)}">${escapeXml(p.text)}</phoneme>`
    : escapeXml(p.text)).join('') + '</speak>';
}
// Without any reading, send the same plain text as before so existing questions sound unchanged.
export function googleInput(parts: SpeechPart[]): { text: string } | { ssml: string } {
  return parts.some(p => p.reading) ? { ssml: ssmlSpeech(parts) } : { text: parts.map(p => p.text).join('') };
}
