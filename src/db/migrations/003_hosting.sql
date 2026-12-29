-- Used when there is no lasting disk (Vercel). Contents are encrypted before they arrive here.
CREATE TABLE blobs (name TEXT PRIMARY KEY, data BLOB NOT NULL) STRICT;
-- Attempt counters, shared by every server process. Keys are hashed: no email or IP address is stored.
CREATE TABLE limits (key TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL) STRICT;
