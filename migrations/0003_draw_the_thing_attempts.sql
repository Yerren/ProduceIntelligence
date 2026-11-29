-- Draw The Thing: every daily attempt's clock and brush strokes, kept by the worker from the
-- strokes sent to it for scoring, so a recorded result's time and brush strokes can't be made up.
CREATE TABLE draw_the_thing_attempts (
  day TEXT NOT NULL,          -- the daily word's New Zealand date, YYYY-MM-DD
  attempt TEXT NOT NULL,      -- id from the word token
  started_at INTEGER NOT NULL, -- ms since the epoch the first stroke arrived
  strokes INTEGER NOT NULL,   -- strokes arrived until it was solved
  solved_at INTEGER,          -- ms since the epoch the winning stroke arrived, null until then
  PRIMARY KEY (day, attempt)
);
