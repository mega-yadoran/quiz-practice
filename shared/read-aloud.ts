import { z } from 'zod';
import { parseReadingHints, plainSpeech, spokenText, type ReadingHint } from './speech';

// Reading questions out to other players: one collection at a time, in the order registered.
// Neither finished nor position: open the collection where it was left off.
// Both are absolute, so a resent request cannot skip a question.
export const readAloudMoveSchema = z.object({
  collection: z.string().trim().max(100),
  finished: z.string().min(1).max(100).optional(),
  position: z.number().int().min(1).max(1_000_000).optional(),
});
export interface ReadAloudQuestion { id: string; text: string; answer: string; aliases: string[]; retryAliases: string[]; note: string }
export interface ReadAloudState { collection: string; total: number; position: number; completed: boolean; question: ReadAloudQuestion | null }
export interface ReadAloudOptions {
  last: { name: string; total: number; progress: number } | null;
  collections: { name: string; total: number; progress: number }[];
}

// done counts the questions before the saved one, plus that one itself once it has been read (completed).
// Counting from its place still works after questions are added, moved or deleted.
export function resumeAt(done: number, total: number, finished: boolean): { index: number; completed: boolean; progress: number } {
  const completed = finished && done >= total;
  const index = Math.max(0, Math.min(done, total - 1));
  return { index, completed, progress: completed ? total : index };
}

// Kanji, foreign words and numbers get a reading; kana, symbols and the 〇〇 blank do not.
const needsReading = /(?![\p{Script=Hiragana}\p{Script=Katakana}ー〇])[\p{L}\p{N}]/u;
// Write the registered readings after each word: 狛治（はくじ）. A word is annotated once, and not when the text
// already has parentheses after it. Text inside parentheses is left as it is.
export function annotateReadings(text: string, readingHints: string, dictionary: ReadingHint[] = []): string {
  const spoken = spokenText(text);
  const readings = new Map<string, string>();
  for (const h of [...dictionary, ...parseReadingHints(readingHints).hints]) if (spoken.includes(h.term)) readings.set(h.term, h.reading);
  const terms = [...readings.keys()].sort((a, b) => b.length - a.length);
  const seen = new Set<string>();
  let depth = 0;
  let result = '';
  for (let i = 0; i < text.length;) {
    const char = text[i];
    if ('（('.includes(char)) depth++;
    else if ('）)'.includes(char) && depth > 0) depth--;
    else if (depth === 0) {
      const term = terms.find(t => text.startsWith(t, i));
      if (term) {
        result += term;
        i += term.length;
        if (!seen.has(term) && needsReading.test(term) && !/^[（(]/.test(text.slice(i))) result += `（${plainSpeech([{ text: term, reading: readings.get(term) }])}）`;
        seen.add(term);
        continue;
      }
    }
    result += char;
    i++;
  }
  return result;
}
