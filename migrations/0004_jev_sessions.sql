-- Jev calls let through for each scoring session (see admitJevCall in worker/index.js), so passing
-- one Turnstile check only buys so many. A session's row goes once it has expired.
CREATE TABLE jev_sessions (
  id TEXT PRIMARY KEY,        -- session id from the session cookie
  expires INTEGER NOT NULL,   -- ms since the epoch the session runs out
  calls INTEGER NOT NULL      -- Jev calls let through so far
);
CREATE INDEX jev_sessions_expires ON jev_sessions (expires);
