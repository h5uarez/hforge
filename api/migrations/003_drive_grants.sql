CREATE TABLE drive_grants (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed_token TEXT NOT NULL
);
