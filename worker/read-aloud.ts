import { annotateReadings, resumeAt, sortIds, type ReadAloudOptions, type ReadAloudProgress, type ReadAloudState } from '../shared/read-aloud';
import type { ReadingHint } from '../shared/speech';

// Hidden questions are included: hiding is about the owner's own practice.
export async function readAloudOptions(db: D1Database): Promise<ReadAloudOptions> {
  const [sets, saved, ids] = await Promise.all([
    db.prepare('SELECT s.name,COUNT(q.id) total FROM question_sets s JOIN questions q ON q.collection=s.name AND q.deleted_at IS NULL GROUP BY s.name ORDER BY s.created_at DESC,s.name').all<{ name: string; total: number }>(),
    db.prepare('SELECT collection,question_id,completed FROM read_aloud_progress ORDER BY updated_at DESC').all<ReadAloudProgress & { collection: string }>(),
    db.prepare('SELECT id,collection FROM questions WHERE deleted_at IS NULL AND collection IN (SELECT collection FROM read_aloud_progress)').all<{ id: string; collection: string }>(),
  ]);
  const idsOf = new Map<string, string[]>();
  for (const { id, collection } of ids.results) {
    const list = idsOf.get(collection);
    if (list) list.push(id); else idsOf.set(collection, [id]);
  }
  const progressOf = new Map(saved.results.map(row => [row.collection, resumeAt(idsOf.get(row.collection) ?? [], row).progress]));
  const collections = sets.results.map(s => ({ ...s, progress: progressOf.get(s.name) ?? 0 }));
  const last = saved.results.map(row => collections.find(s => s.name === row.collection)).find(Boolean) ?? null;
  return { last, collections };
}

export async function moveReadAloud(db: D1Database, { collection, finished, position }: { collection: string; finished?: string; position?: number }, dictionary: ReadingHint[]): Promise<ReadAloudState> {
  const rows = await db.prepare('SELECT id FROM questions WHERE collection=? AND deleted_at IS NULL').bind(collection).all<{ id: string }>();
  const ids = sortIds(rows.results.map(r => r.id));
  if (!ids.length) return { collection, total: 0, position: 0, completed: false, question: null };
  const target: ReadAloudProgress = finished !== undefined ? { question_id: finished, completed: 1 }
    : position !== undefined ? { question_id: ids[Math.min(position, ids.length) - 1], completed: 0 }
    : await db.prepare('SELECT question_id,completed FROM read_aloud_progress WHERE collection=?').bind(collection).first<ReadAloudProgress>() ?? { question_id: ids[0], completed: 0 };
  const { index, completed } = resumeAt(ids, target);
  await db.prepare(`INSERT INTO read_aloud_progress(collection,question_id,completed) VALUES(?,?,?)
    ON CONFLICT(collection) DO UPDATE SET question_id=excluded.question_id,completed=excluded.completed,updated_at=excluded.updated_at`).bind(collection, ids[index], Number(completed)).run();
  // The current text, not a snapshot: corrections made while reading out show up at once.
  const q = await db.prepare('SELECT id,text,answer,aliases,retryAliases,note,readingHints FROM questions WHERE id=?').bind(ids[index])
    .first<{ id: string; text: string; answer: string; aliases: string; retryAliases: string; note: string; readingHints: string }>();
  return {
    collection, total: ids.length, position: index + 1, completed,
    question: q && { id: q.id, text: annotateReadings(q.text, q.readingHints, dictionary), answer: q.answer, aliases: JSON.parse(q.aliases), retryAliases: JSON.parse(q.retryAliases), note: q.note },
  };
}
