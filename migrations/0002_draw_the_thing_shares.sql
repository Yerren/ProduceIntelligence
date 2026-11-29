-- Draw The Thing: each result can be shared by a link carrying its public share id, which shows
-- the drawing (replayed from `replay`) to friends who've solved the same day's word.
ALTER TABLE draw_the_thing_results ADD COLUMN share_id TEXT;
ALTER TABLE draw_the_thing_results ADD COLUMN replay TEXT; -- JSON list of strokes, 'u' (undo) and 'c' (clear)
CREATE UNIQUE INDEX draw_the_thing_results_share_id ON draw_the_thing_results (share_id);
