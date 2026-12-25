-- How far each collection has been read out to other players. Separate from practice rounds and never counted in stats.
-- question_id is the question on screen; completed=1 means the last question has also been read.
CREATE TABLE read_aloud_progress(
  collection TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES questions(id),
  completed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
