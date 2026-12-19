import { z } from 'zod';
import type { PracticeState } from './model';

// Spaced-repetition review of favorite questions. Scheduling itself lives in schedule.ts so the
// browser bundle does not need the FSRS library; this file holds the shared rules and types.

/** Anki-style day boundary: a new review day starts at 4:00 Japan time. */
export const REVIEW_DAY_START_HOUR = 4;
export const REVIEW_NEW_PER_DAY = 20;
export const REVIEW_PER_DAY = 200;

/** FSRS ratings, numbered as in Anki and ts-fsrs. */
export const RATING = { again: 1, hard: 2, good: 3, easy: 4 } as const;
export type ReviewRating = 1 | 2 | 3 | 4;
export const ratingLabel: Record<ReviewRating, string> = { 1: 'もう一回', 2: '危なかった', 3: '正解', 4: '簡単' };
/** Card states as stored in review_cards.state (same numbers as ts-fsrs State). */
export const CARD_STATE = { new: 0, learning: 1, review: 2, relearning: 3 } as const;

/**
 * Rating applied automatically from the judged answer.
 * Wrong answers and "わからない" are Again. A correct answer (including one changed to correct
 * by hand) is Good, unless the player first needed a "もう一回" retry, which counts as Hard.
 */
export function automaticRating(result: { correct: boolean; skipped: boolean; retried?: boolean }): ReviewRating {
  if (result.skipped || !result.correct) return RATING.again;
  return result.retried ? RATING.hard : RATING.good;
}
/** Ratings the player may pick for a judged answer: only Again when wrong, Hard/Good/Easy when correct. */
export function allowedRatings(result: { correct: boolean; skipped: boolean }): ReviewRating[] {
  return result.correct && !result.skipped ? [RATING.hard, RATING.good, RATING.easy] : [RATING.again];
}

/** The review day containing `now`, as ISO instants. The day runs from 4:00 to 4:00 Japan time. */
export function reviewDay(now: Date): { start: string; end: string } {
  const offset = (9 - REVIEW_DAY_START_HOUR) * 3600_000;
  const shifted = new Date(now.getTime() + offset);
  const start = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - offset;
  return { start: new Date(start).toISOString(), end: new Date(start + 86_400_000).toISOString() };
}

/** Japanese label for the wait until the next review, such as 10分後 or 3日後. */
export function intervalLabel(from: string | Date, to: string | Date): string {
  const minutes = Math.max(0, (new Date(to).getTime() - new Date(from).getTime()) / 60_000);
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))}分後`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)}時間後`;
  const days = Math.round(hours / 24);
  if (days < 31) return `${days}日後`;
  if (days < 365) return `${Math.round(days / 30 * 10) / 10}か月後`;
  return `${Math.round(days / 365 * 10) / 10}年後`;
}

/** Time left as mm:ss (h:mm:ss from one hour), or an empty string once it has passed. */
export function countdownLabel(ms: number): string {
  const total = Math.ceil(ms / 1000);
  if (total <= 0) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const mmss = `${pad(Math.floor(total % 3600 / 60))}:${pad(total % 60)}`;
  return hours ? `${hours}:${mmss}` : mmss;
}

export const reviewRateSchema = z.object({ attemptId: z.string().trim().min(1).max(100), rating: z.number().int().min(1).max(4) });
export const favoriteSchema = z.object({ favorite: z.boolean(), attemptId: z.string().trim().min(1).max(100).optional() });

export interface ReviewInfo {
  /** Cards still to review today: learning/relearning steps, due reviews and new cards within the daily limits. */
  counts: { learning: number; review: number; new: number };
  doneToday: number;
  /** Active cards in the review list. */
  cards: number;
  /** Earliest upcoming learning step when nothing can be asked right now. */
  nextDue: string | null;
  /** For the shown answered attempt: the rating in effect and the due date of each allowed rating. */
  rating: ReviewRating | null;
  reviewedAt: string | null;
  options: { rating: ReviewRating; due: string }[];
}
export type ReviewState = PracticeState & { review: ReviewInfo };
