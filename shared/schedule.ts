import { fsrs, generatorParameters, type Card, type Grade } from 'ts-fsrs';
import type { ReviewRating } from './review';

// FSRS (the scheduler used by current Anki) through the MIT-licensed ts-fsrs package.
// Short steps re-ask a new or forgotten question after 10 minutes, like Anki's learning steps.
const scheduler = fsrs(generatorParameters({
  request_retention: 0.9,
  maximum_interval: 36500,
  enable_fuzz: true,
  enable_short_term: true,
  learning_steps: ['10m'],
  relearning_steps: ['10m'],
}));

/** Scheduling fields stored in review_cards (dates as ISO strings). */
export interface ScheduleFields {
  state: number;
  due: string;
  stability: number;
  difficulty: number;
  elapsed_days: number;
  scheduled_days: number;
  learning_steps: number;
  reps: number;
  lapses: number;
  last_review: string | null;
}

function toCard(fields: ScheduleFields): Card {
  return {
    state: fields.state, due: new Date(fields.due), stability: fields.stability, difficulty: fields.difficulty,
    elapsed_days: fields.elapsed_days, scheduled_days: fields.scheduled_days, learning_steps: fields.learning_steps,
    reps: fields.reps, lapses: fields.lapses, ...(fields.last_review ? { last_review: new Date(fields.last_review) } : {}),
  };
}
function fromCard(card: Card): ScheduleFields {
  return {
    state: card.state, due: card.due.toISOString(), stability: card.stability, difficulty: card.difficulty,
    elapsed_days: card.elapsed_days, scheduled_days: card.scheduled_days, learning_steps: card.learning_steps,
    reps: card.reps, lapses: card.lapses, last_review: card.last_review ? card.last_review.toISOString() : null,
  };
}
/** Only the scheduling fields, so a database row can be stored as a log's previous state. */
export function scheduleFields(row: ScheduleFields): ScheduleFields {
  return fromCard(toCard(row));
}
/** The card after answering with `rating` at `now`. The same inputs always give the same result. */
export function scheduleReview(before: ScheduleFields, rating: ReviewRating, now: Date): ScheduleFields {
  return fromCard(scheduler.next(toCard(before), now, rating as Grade).card);
}
/** Due date for each rating, shown on the rating buttons. */
export function previewReview(before: ScheduleFields, ratings: ReviewRating[], now: Date): { rating: ReviewRating; due: string }[] {
  return ratings.map(rating => ({ rating, due: scheduleReview(before, rating, now).due }));
}
