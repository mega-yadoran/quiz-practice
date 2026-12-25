import { annotateReadings, resumeAt, type ReadAloudOptions, type ReadAloudState } from '../shared/read-aloud';
import type { ReadingHint } from '../shared/speech';

// Questions are read in the order they were first registered (rowid), which is the row order of the imported CSV.
// Updating a question keeps its rowid, and deletion is logical, so a saved question always has a place in the order.
// Hidden questions are included: hiding is about the owner's own practice.
export async function readAloudOptions(db: D1Database): Promise<ReadAloudOptions> {
  const rows = await db.prepare(`SELECT s.name,COUNT(q.id) total,COALESCE(SUM(q.rowid<cur.rowid OR (p.completed=1 AND q.rowid=cur.rowid)),0) done,p.completed,p.updated_at
    FROM question_sets s JOIN questions q ON q.collection=s.name AND q.deleted_at IS NULL
    LEFT JOIN read_aloud_progress p ON p.collection=s.name LEFT JOIN questions cur ON cur.id=p.question_id
    GROUP BY s.name ORDER BY s.created_at DESC,s.name`).all<{ name: string; total: number; done: number; completed: number | null; updated_at: string | null }>();
  const collections = rows.results.map(r => ({ name: r.name, total: r.total, progress: resumeAt(r.done, r.total, Boolean(r.completed)).progress }));
  let last = -1;
  rows.results.forEach((r, i) => { if (r.updated_at && (last < 0 || r.updated_at > rows.results[last].updated_at!)) last = i; });
  return { last: collections[last] ?? null, collections };
}

export async function moveReadAloud(db: D1Database, { collection, finished, position }: { collection: string; finished?: string; position?: number }, dictionary: ReadingHint[]): Promise<ReadAloudState> {
  const empty: ReadAloudState = { collection, total: 0, position: 0, completed: false, question: null };
  const total = (await db.prepare('SELECT COUNT(*) total FROM questions WHERE collection=? AND deleted_at IS NULL').bind(collection).first<{ total: number }>())?.total ?? 0;
  if (!total) return empty;
  let place = { index: Math.min(position ?? 1, total) - 1, completed: false };
  if (finished !== undefined || position === undefined) {
    const from = finished !== undefined ? { question_id: finished, completed: 1 }
      : await db.prepare('SELECT question_id,completed FROM read_aloud_progress WHERE collection=?').bind(collection).first<{ question_id: string; completed: number }>();
    if (from) {
      const row = await db.prepare('SELECT COUNT(*) done FROM questions cur JOIN questions q ON q.rowid<cur.rowid OR (?=1 AND q.rowid=cur.rowid) WHERE cur.id=? AND q.collection=? AND q.deleted_at IS NULL')
        .bind(from.completed, from.question_id, collection).first<{ done: number }>();
      place = resumeAt(row?.done ?? 0, total, Boolean(from.completed));
    }
  }
  // The current text, not a snapshot: corrections made while reading out show up at once.
  const q = await db.prepare('SELECT id,text,answer,aliases,retryAliases,note,readingHints FROM questions WHERE collection=? AND deleted_at IS NULL ORDER BY rowid LIMIT 1 OFFSET ?').bind(collection, place.index)
    .first<{ id: string; text: string; answer: string; aliases: string; retryAliases: string; note: string; readingHints: string }>();
  if (!q) return empty;
  await db.prepare(`INSERT INTO read_aloud_progress(collection,question_id,completed) VALUES(?,?,?)
    ON CONFLICT(collection) DO UPDATE SET question_id=excluded.question_id,completed=excluded.completed,updated_at=excluded.updated_at`).bind(collection, q.id, Number(place.completed)).run();
  return {
    collection, total, position: place.index + 1, completed: place.completed,
    question: { id: q.id, text: annotateReadings(q.text, q.readingHints, dictionary), answer: q.answer, aliases: JSON.parse(q.aliases), retryAliases: JSON.parse(q.retryAliases), note: q.note },
  };
}
