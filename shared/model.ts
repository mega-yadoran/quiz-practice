import { z } from 'zod';
import { parseReadingHints } from './speech';

export const questionSchema = z.object({
  id: z.string().trim().min(1).max(100).regex(/^[\p{L}\p{N}_.-]+$/u, 'IDは文字・数字・ハイフン・アンダースコアで指定してください'),
  text: z.string().trim().min(1, '問題文がありません').max(4000),
  answer: z.string().trim().min(1, '正解がありません').max(300),
  aliases: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
  retryAliases: z.array(z.string().trim().min(1).max(300)).max(50).default([]),
  collection: z.string().trim().max(100).default(''),
  majorCategory: z.string().trim().max(100).default(''),
  minorCategory: z.string().trim().max(100).default(''),
  reading: z.string().trim().max(4000).default(''),
  // Omitted (e.g. a CSV without the column) keeps the stored hints when an existing question is updated.
  readingHints: z.string().trim().max(2000).superRefine((v, ctx) => { for (const message of parseReadingHints(v).errors) ctx.addIssue({ code: 'custom', message }); }).optional(),
  category: z.string().trim().max(100).default(''),
  source: z.string().trim().max(1000).default(''),
  note: z.string().trim().max(4000).default(''),
});
export type Question = z.infer<typeof questionSchema>;
export type QuestionRow = Question & { hidden: boolean; favorite: boolean; created_at: string; updated_at: string };

// Preserve internal spaces, punctuation and kana differences unless explicitly registered.
// The one exception is the two Japanese quotation styles: 『』 and 「」 (half-width ｢｣ become 「」 under NFKC)
// mark the same thing in a title such as 組曲『ニコニコ動画』, so a player who types either form is not marked wrong.
export function normalizeAnswer(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/「/g, '『').replace(/」/g, '』');
}
export function isCorrect(value: string, question: Pick<Question, 'answer' | 'aliases'>): boolean {
  const normalized = normalizeAnswer(value);
  return normalized.length > 0 && [question.answer, ...question.aliases].some(a => normalizeAnswer(a) === normalized);
}
export function judgeAnswer(value: string, question: Pick<Question, 'answer' | 'aliases' | 'retryAliases'>): 'correct' | 'retry' | 'incorrect' {
  if (isCorrect(value, question)) return 'correct';
  const normalized = normalizeAnswer(value);
  return normalized && question.retryAliases.some(a => normalizeAnswer(a) === normalized) ? 'retry' : 'incorrect';
}

export interface PracticeAttempt {
  id: string;
  questionId: string;
  text: string;
  reading: string;
  readingHints: string;
  category: string;
  collection: string;
  majorCategory: string;
  minorCategory: string;
  retryRequested: boolean;
  answered: boolean;
  hidden: boolean;
  favorite: boolean;
  answer?: string;
  aliases?: string[];
  retryAliases?: string[];
  note?: string;
  source?: string;
  submittedAnswer?: string;
  correct?: boolean;
  overridden?: boolean;
  skipped?: boolean;
}
export interface PracticeState {
  collection?: string | null;
  attempt: PracticeAttempt | null;
  round: number;
  total: number;
  seen: number;
  completed: boolean;
}
export interface Stats { total: number; favorites: number; answered: number; correct: number; today: number; skipped: number; reviewDue: number }
export interface Settings { rate: number; showQuestion: boolean }
