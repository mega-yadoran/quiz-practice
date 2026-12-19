-- Spaced-repetition review of favorite questions (Anki-style, FSRS).
-- Review questions reuse attempts for snapshots, answers and speech. Review rounds (review=1) are
-- disposable containers: a new one starts when a question is asked again on the same day.
ALTER TABLE rounds ADD COLUMN review INTEGER NOT NULL DEFAULT 0 CHECK(review IN (0,1));
CREATE INDEX rounds_review ON rounds(review,invalidated,id DESC);

-- One card per favorite. Removing the favorite pauses the card (active=0) and keeps its memory state.
CREATE TABLE review_cards (
  question_id TEXT PRIMARY KEY REFERENCES questions(id) ON DELETE CASCADE,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  state INTEGER NOT NULL DEFAULT 0 CHECK(state BETWEEN 0 AND 3),
  due TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  stability REAL NOT NULL DEFAULT 0,
  difficulty REAL NOT NULL DEFAULT 0,
  elapsed_days INTEGER NOT NULL DEFAULT 0,
  scheduled_days INTEGER NOT NULL DEFAULT 0,
  learning_steps INTEGER NOT NULL DEFAULT 0,
  reps INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0,
  last_review TEXT,
  -- Incremented by each new review; guards against applying a resent answer twice.
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX review_cards_queue ON review_cards(active,state,due);

-- One log per rated answer. before/after hold the scheduling fields as JSON so a rating can be changed
-- (recomputed from before) until the card is reviewed again.
CREATE TABLE review_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id TEXT NOT NULL UNIQUE REFERENCES attempts(id),
  question_id TEXT NOT NULL REFERENCES questions(id),
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 4),
  -- 1 when answered in the review screen; 0 when the first rating came from a 問題集 answer.
  in_review INTEGER NOT NULL CHECK(in_review IN (0,1)),
  state_before INTEGER NOT NULL,
  version_before INTEGER NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX review_logs_day ON review_logs(in_review,reviewed_at);
CREATE INDEX review_logs_question ON review_logs(question_id,id);

-- Existing favorites start as new cards in the order they were added.
INSERT INTO review_cards(question_id,created_at) SELECT question_id,created_at FROM favorites;

CREATE TRIGGER review_card_favorited AFTER INSERT ON favorites BEGIN
  INSERT OR IGNORE INTO review_cards(question_id) VALUES(NEW.question_id);
  UPDATE review_cards SET active=1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE question_id=NEW.question_id AND active=0;
END;
CREATE TRIGGER review_card_unfavorited AFTER DELETE ON favorites BEGIN
  UPDATE review_cards SET active=0,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE question_id=OLD.question_id AND active=1;
  UPDATE attempts SET cancelled=1,skipped=1,retry_requested=0,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE question_id=OLD.question_id AND answered_at IS NULL AND round_id IN (SELECT id FROM rounds WHERE review=1);
END;

-- Question changes reset 問題集 rounds only; review rounds are not scoped by collection.
DROP TRIGGER practice_added;
DROP TRIGGER practice_membership;
DROP TRIGGER practice_restored;
CREATE TRIGGER practice_added AFTER INSERT ON questions WHEN NEW.deleted_at IS NULL BEGIN
  UPDATE rounds SET invalidated=1 WHERE invalidated=0 AND review=0 AND favorite_only=0 AND (collection IS NULL OR collection=NEW.collection);
  UPDATE attempts SET cancelled=1,skipped=1,retry_requested=0,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE answered_at IS NULL AND round_id IN (SELECT id FROM rounds WHERE invalidated=1);
END;
CREATE TRIGGER practice_membership AFTER UPDATE OF collection,deleted_at ON questions
WHEN (OLD.deleted_at IS NULL) != (NEW.deleted_at IS NULL)
  OR (OLD.deleted_at IS NULL AND NEW.deleted_at IS NULL AND OLD.collection != NEW.collection AND EXISTS(SELECT 1 FROM question_sets WHERE name=OLD.collection))
BEGIN
  UPDATE rounds SET invalidated=1 WHERE invalidated=0 AND review=0 AND favorite_only=0 AND (
    (collection IS NULL AND (OLD.deleted_at IS NULL) != (NEW.deleted_at IS NULL))
    OR (collection=OLD.collection AND OLD.deleted_at IS NULL)
    OR (collection=NEW.collection AND NEW.deleted_at IS NULL));
  UPDATE attempts SET cancelled=1,skipped=1,retry_requested=0,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE answered_at IS NULL AND round_id IN (SELECT id FROM rounds WHERE invalidated=1);
END;
CREATE TRIGGER practice_restored AFTER UPDATE OF hidden ON questions
WHEN OLD.hidden=1 AND NEW.hidden=0 AND NEW.deleted_at IS NULL BEGIN
  UPDATE rounds SET invalidated=1 WHERE invalidated=0 AND review=0 AND (collection IS NULL OR collection=NEW.collection);
  UPDATE attempts SET cancelled=1,skipped=1,retry_requested=0,answered_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE answered_at IS NULL AND round_id IN (SELECT id FROM rounds WHERE invalidated=1);
END;
