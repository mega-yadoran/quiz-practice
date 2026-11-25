-- Readings for words the voice gets wrong. Empty values keep the previous plain-text speech.
ALTER TABLE questions ADD COLUMN readingHints TEXT NOT NULL DEFAULT '';
ALTER TABLE attempts ADD COLUMN readingHints TEXT NOT NULL DEFAULT '';
CREATE TABLE speech_dictionary(
  term TEXT PRIMARY KEY,
  reading TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
