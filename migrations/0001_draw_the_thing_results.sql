-- Draw The Thing: the time and brush strokes of every solved daily word, one row per attempt.
CREATE TABLE draw_the_thing_results (
  day TEXT NOT NULL,          -- the daily word's New Zealand date, YYYY-MM-DD
  attempt TEXT NOT NULL,      -- id from the word token, so an attempt counts once
  seconds INTEGER NOT NULL,   -- first brush stroke to solving it
  strokes INTEGER NOT NULL,
  created_at INTEGER NOT NULL, -- ms since the epoch
  PRIMARY KEY (day, attempt)
);
