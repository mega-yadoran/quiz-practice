import { allowedRatings, automaticRating, CARD_STATE, REVIEW_NEW_PER_DAY, REVIEW_PER_DAY, reviewDay, type ReviewRating, type ReviewState } from '../shared/review';
import { previewReview, scheduleFields, scheduleReview, type ScheduleFields } from '../shared/schedule';

// D1 queries for the review screen. Cards come from favorites; questions are asked through attempts in
// review rounds so the snapshot, answer resend protection and speech work exactly as in 問題集.

export type CardRow = ScheduleFields & { question_id: string; active: number; version: number };
type LogRow = { attempt_id: string; question_id: string; rating: number; version_before: number; before: string; after: string; reviewed_at: string };
type AttemptRow = Record<string, unknown> & {
  id: string; question_id: string; question_text: string; reading: string; readingHints: string; answer: string; aliases: string; retryAliases: string;
  collection: string; majorCategory: string; minorCategory: string; category: string; note: string; source: string; retry_requested: number;
  submitted_answer: string | null; correct: number | null; overridden: number; skipped: number; answered_at: string | null; favorite: number; hidden: number;
};

const now = () => new Date();
// A card can be asked while it is in the list and its question is neither deleted nor hidden.
const eligible = `c.active=1 AND EXISTS(SELECT 1 FROM questions q WHERE q.id=c.question_id AND q.deleted_at IS NULL AND q.hidden=0)`;
const latestRound = `(SELECT id FROM rounds WHERE review=1 AND invalidated=0 ORDER BY id DESC LIMIT 1)`;

async function quotas(db: D1Database, day: { start: string }) {
  const done = await db.prepare(`SELECT COUNT(*) total,COUNT(CASE WHEN state_before=${CARD_STATE.new} THEN 1 END) new,COUNT(CASE WHEN state_before=${CARD_STATE.review} THEN 1 END) review
    FROM review_logs WHERE in_review=1 AND reviewed_at>=?`).bind(day.start).first<{ total: number; new: number; review: number }>();
  return { doneToday: done?.total ?? 0, newLeft: Math.max(0, REVIEW_NEW_PER_DAY - (done?.new ?? 0)), reviewLeft: Math.max(0, REVIEW_PER_DAY - (done?.review ?? 0)) };
}

/** Cards left for today within the daily limits, plus the next learning step when nothing is due yet. */
export async function reviewCounts(db: D1Database, at = now()) {
  const day = reviewDay(at);
  const [row, quota] = await Promise.all([
    // Learning steps are minutes long, so every card in a step counts as today's work.
    db.prepare(`SELECT COUNT(CASE WHEN c.state IN (${CARD_STATE.learning},${CARD_STATE.relearning}) THEN 1 END) learning,
      COUNT(CASE WHEN c.state=${CARD_STATE.review} AND c.due<? THEN 1 END) review,
      COUNT(CASE WHEN c.state=${CARD_STATE.new} THEN 1 END) new,
      COUNT(*) cards,
      MIN(CASE WHEN c.state IN (${CARD_STATE.learning},${CARD_STATE.relearning}) THEN c.due END) nextDue
      FROM review_cards c WHERE ${eligible}`).bind(day.end).first<{ learning: number; review: number; new: number; cards: number; nextDue: string | null }>(),
    quotas(db, day),
  ]);
  return {
    counts: { learning: row?.learning ?? 0, review: Math.min(row?.review ?? 0, quota.reviewLeft), new: Math.min(row?.new ?? 0, quota.newLeft) },
    doneToday: quota.doneToday, cards: row?.cards ?? 0, nextDue: row?.nextDue ?? null, quota,
  };
}
export async function reviewDueTotal(db: D1Database) {
  const { counts } = await reviewCounts(db);
  return counts.learning + counts.review + counts.new;
}

/** The next card to ask: due learning steps, then due reviews, then new cards (oldest favorite first). */
async function pickCard(db: D1Database, at: Date, quota: { newLeft: number; reviewLeft: number }) {
  const nowIso = at.toISOString();
  const learning = await db.prepare(`SELECT question_id FROM review_cards c WHERE c.state IN (${CARD_STATE.learning},${CARD_STATE.relearning}) AND c.due<=? AND ${eligible} ORDER BY c.due,c.question_id LIMIT 1`).bind(nowIso).first<{ question_id: string }>();
  if (learning) return learning.question_id;
  if (quota.reviewLeft > 0) {
    const review = await db.prepare(`SELECT question_id FROM review_cards c WHERE c.state=${CARD_STATE.review} AND c.due<? AND ${eligible} ORDER BY c.due,c.question_id LIMIT 1`).bind(reviewDay(at).end).first<{ question_id: string }>();
    if (review) return review.question_id;
  }
  if (quota.newLeft > 0) {
    const fresh = await db.prepare(`SELECT question_id FROM review_cards c WHERE c.state=${CARD_STATE.new} AND ${eligible} ORDER BY c.created_at,c.rowid LIMIT 1`).first<{ question_id: string }>();
    if (fresh) return fresh.question_id;
  }
  return null;
}

/** Current review question (pending or last answered) with today's counts and rating choices. */
export async function getReview(db: D1Database, at = now()): Promise<ReviewState> {
  const round = await db.prepare(`SELECT id,number FROM rounds WHERE review=1 AND invalidated=0 ORDER BY id DESC LIMIT 1`).first<{ id: number; number: number }>();
  const [counts, row] = await Promise.all([
    reviewCounts(db, at),
    round ? db.prepare(`SELECT a.*,(SELECT hidden FROM questions WHERE id=a.question_id) hidden,f.question_id IS NOT NULL favorite FROM attempts a LEFT JOIN favorites f ON f.question_id=a.question_id
      WHERE a.round_id=? AND a.cancelled=0 AND EXISTS(SELECT 1 FROM questions q WHERE q.id=a.question_id AND q.deleted_at IS NULL AND (q.hidden=0 OR a.answered_at IS NOT NULL)) ORDER BY a.rowid DESC LIMIT 1`).bind(round.id).first<AttemptRow>() : null,
  ]);
  const remaining = counts.counts.learning + counts.counts.review + counts.counts.new;
  const state: ReviewState = {
    collection: null, round: round?.number ?? 0, total: remaining, seen: counts.doneToday, completed: false, attempt: null,
    review: { counts: counts.counts, doneToday: counts.doneToday, cards: counts.cards, nextDue: counts.nextDue, rating: null, reviewedAt: null, options: [] },
  };
  if (!row) return state;
  const answered = row.answered_at !== null;
  state.attempt = {
    id: row.id, questionId: row.question_id, text: row.question_text, reading: row.reading, readingHints: row.readingHints,
    collection: row.collection, majorCategory: row.majorCategory, minorCategory: row.minorCategory, retryRequested: Boolean(row.retry_requested) && !answered, category: row.category,
    favorite: Boolean(row.favorite), hidden: Boolean(row.hidden), answered,
    ...(answered ? { answer: row.answer, aliases: JSON.parse(row.aliases), retryAliases: JSON.parse(row.retryAliases), note: row.note, source: row.source, submittedAnswer: row.submitted_answer ?? '', correct: Boolean(row.correct), overridden: Boolean(row.overridden), skipped: Boolean(row.skipped) } : {}),
  };
  if (answered) {
    const log = await db.prepare('SELECT rating,before,reviewed_at FROM review_logs WHERE attempt_id=?').bind(row.id).first<LogRow>();
    if (log) {
      const ratings = allowedRatings({ correct: Boolean(row.correct), skipped: Boolean(row.skipped) });
      Object.assign(state.review, { rating: log.rating as ReviewRating, reviewedAt: log.reviewed_at, options: previewReview(JSON.parse(log.before), ratings, new Date(log.reviewed_at)) });
    }
  }
  return state;
}

/** Ask the next due card. Repeated or simultaneous calls keep a single pending question. */
export async function nextReview(db: D1Database, at = now()): Promise<ReviewState> {
  const current = await getReview(db, at);
  if (current.attempt && !current.attempt.answered) return current;
  const { quota } = await reviewCounts(db, at);
  const questionId = await pickCard(db, at, quota);
  // Start a new review round when the card was already asked in this one (a same-day learning step),
  // or, with nothing to ask, so the finished screen no longer shows the last answer. Never while a question is pending.
  await db.prepare(`INSERT INTO rounds(start_key,collection,favorite_only,number,review)
    SELECT 0,NULL,0,COALESCE((SELECT MAX(number)+1 FROM rounds WHERE review=1),1),1
    WHERE NOT EXISTS(SELECT 1 FROM rounds WHERE review=1 AND invalidated=0)
    OR (NOT EXISTS(SELECT 1 FROM attempts WHERE round_id=${latestRound} AND answered_at IS NULL)
      AND EXISTS(SELECT 1 FROM attempts WHERE round_id=${latestRound} AND (? IS NULL OR question_id=?)))`).bind(questionId, questionId).run();
  if (questionId) {
    await db.prepare(`INSERT OR IGNORE INTO attempts(id,round_id,question_id,question_text,reading,answer,aliases,category,note,source,collection,majorCategory,minorCategory,retryAliases,readingHints)
      SELECT ?,${latestRound},q.id,q.text,q.reading,q.answer,q.aliases,q.category,q.note,q.source,q.collection,q.majorCategory,q.minorCategory,q.retryAliases,q.readingHints
      FROM questions q JOIN review_cards c ON c.question_id=q.id WHERE q.id=? AND ${eligible}`).bind(crypto.randomUUID(), questionId).run();
  }
  return getReview(db, at);
}

function logStatements(db: D1Database, card: CardRow, attemptId: string, rating: ReviewRating, reviewedAt: Date, inReview: boolean) {
  const before = scheduleFields(card);
  const after = scheduleReview(before, rating, reviewedAt);
  return [
    // Only the first answer of an attempt is logged; a resend finds the log (UNIQUE attempt_id) or a newer card version.
    db.prepare(`INSERT OR IGNORE INTO review_logs(attempt_id,question_id,rating,in_review,state_before,version_before,before,after,reviewed_at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM attempts WHERE id=? AND answered_at IS NOT NULL AND cancelled=0)
      AND EXISTS(SELECT 1 FROM review_cards WHERE question_id=? AND version=?)`)
      .bind(attemptId, card.question_id, rating, Number(inReview), card.state, card.version, JSON.stringify(before), JSON.stringify(after), reviewedAt.toISOString(), attemptId, card.question_id, card.version),
    updateCard(db, card.question_id, after, card.version, attemptId, true),
  ];
}
function updateCard(db: D1Database, questionId: string, after: ScheduleFields, version: number, attemptId: string, advance: boolean) {
  return db.prepare(`UPDATE review_cards SET state=?,due=?,stability=?,difficulty=?,elapsed_days=?,scheduled_days=?,learning_steps=?,reps=?,lapses=?,last_review=?,
    version=version+?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE question_id=? AND version=? AND EXISTS(SELECT 1 FROM review_logs WHERE attempt_id=? AND version_before=?)`)
    .bind(after.state, after.due, after.stability, after.difficulty, after.elapsed_days, after.scheduled_days, after.learning_steps, after.reps, after.lapses, after.last_review,
      advance ? 1 : 0, questionId, version, attemptId, advance ? version : version - 1);
}

/** Statements that record the answer's rating and move the card, to run in the same batch as the answer update. */
export async function rateAnswerStatements(db: D1Database, questionId: string, attemptId: string, rating: ReviewRating, reviewedAt: Date) {
  const card = await db.prepare('SELECT * FROM review_cards WHERE question_id=?').bind(questionId).first<CardRow>();
  return card ? logStatements(db, card, attemptId, rating, reviewedAt, true) : [];
}

/**
 * Statements that use a 問題集 answer as the first rating of a favorite not reviewed yet; none for other questions.
 * The same question waiting unanswered in the review screen is cancelled so it is not rated twice in a row.
 */
export async function rateFirstStatements(db: D1Database, questionId: string, attemptId: string, rating: ReviewRating, reviewedAt: Date) {
  const card = await db.prepare('SELECT * FROM review_cards WHERE question_id=? AND active=1 AND reps=0 AND state=?').bind(questionId, CARD_STATE.new).first<CardRow>();
  if (!card) return [];
  return [
    ...logStatements(db, card, attemptId, rating, reviewedAt, false),
    db.prepare(`UPDATE attempts SET cancelled=1,skipped=1,retry_requested=0,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE question_id=? AND answered_at IS NULL AND round_id IN (SELECT id FROM rounds WHERE review=1) AND EXISTS(SELECT 1 FROM review_logs WHERE attempt_id=?)`).bind(questionId, attemptId),
  ];
}

/** First rating from a 問題集 answer when the question is added to favorites right after answering it. */
export async function rateFromPractice(db: D1Database, questionId: string, attemptId: string) {
  const attempt = await db.prepare(`SELECT a.correct,a.skipped,a.answered_at FROM attempts a JOIN rounds r ON r.id=a.round_id
    WHERE a.id=? AND a.question_id=? AND a.answered_at IS NOT NULL AND a.cancelled=0 AND r.review=0`).bind(attemptId, questionId).first<{ correct: number; skipped: number; answered_at: string }>();
  if (!attempt) return;
  const rating = automaticRating({ correct: Boolean(attempt.correct), skipped: Boolean(attempt.skipped) });
  const statements = await rateFirstStatements(db, questionId, attemptId, rating, new Date(attempt.answered_at));
  if (statements.length) await db.batch(statements);
}

/** Change the rating of the card's latest review. Returns false when the card was reviewed again since. */
export async function changeRating(db: D1Database, attemptId: string, rating: ReviewRating) {
  const log = await db.prepare('SELECT * FROM review_logs WHERE attempt_id=?').bind(attemptId).first<LogRow>();
  if (!log) return 'missing' as const;
  const attempt = await db.prepare('SELECT correct,skipped FROM attempts WHERE id=?').bind(attemptId).first<{ correct: number; skipped: number }>();
  if (!attempt || !allowedRatings({ correct: Boolean(attempt.correct), skipped: Boolean(attempt.skipped) }).includes(rating)) return 'invalid' as const;
  if (log.rating === rating) return 'ok' as const;
  const after = scheduleReview(JSON.parse(log.before), rating, new Date(log.reviewed_at));
  const version = log.version_before + 1;
  const result = await db.batch([
    db.prepare(`UPDATE review_logs SET rating=?,after=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE attempt_id=? AND EXISTS(SELECT 1 FROM review_cards WHERE question_id=? AND version=?)`)
      .bind(rating, JSON.stringify(after), attemptId, log.question_id, version),
    updateCard(db, log.question_id, after, version, attemptId, false),
  ]);
  return result[0].meta.changes ? 'ok' as const : 'stale' as const;
}
