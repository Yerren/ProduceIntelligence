-- Draw The Thing: solved bonus words that were recorded for sharing. A link carrying the share id
-- shows the drawing (replayed from `replay`) to anyone straight away, as nobody else draws the
-- same bonus word to compare with. Unlike daily results, the time and brush strokes are the page's.
CREATE TABLE draw_the_thing_bonus_shares (
  attempt TEXT PRIMARY KEY,   -- id from the word token, so a bonus word is recorded once
  share_id TEXT NOT NULL UNIQUE,
  word TEXT NOT NULL,
  seconds INTEGER NOT NULL,   -- first brush stroke to solving it
  strokes INTEGER NOT NULL,
  replay TEXT NOT NULL,       -- JSON list of strokes, 'u' (undo) and 'c' (clear)
  created_at INTEGER NOT NULL -- ms since the epoch
);
