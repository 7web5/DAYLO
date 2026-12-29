CREATE TABLE users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  email_verified_at TEXT,
  theme TEXT NOT NULL DEFAULT 'light' CHECK (theme IN ('light','dark','system')),
  timezone TEXT NOT NULL,
  reminder_days TEXT NOT NULL DEFAULT '[3,1,0]',
  email_reminders INTEGER NOT NULL DEFAULT 1,
  synced_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- Only a SHA-256 of each token is stored, so a leaked database cannot be used to sign in.
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE email_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('reset','verify')),
  email TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

-- What every coupon, subscription and return shares.
CREATE TABLE records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category TEXT NOT NULL CHECK (category IN ('coupon','subscription','return')),
  client_key TEXT,
  field_meta TEXT NOT NULL DEFAULT '{}',
  reminder_days TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (user_id, client_key)
) STRICT;
CREATE INDEX records_user ON records(user_id, category);

CREATE TABLE coupons (
  id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  retailer TEXT NOT NULL,
  discount_type TEXT, discount_percent INTEGER, discount_amount INTEGER,
  code TEXT, expires_on TEXT, min_purchase INTEGER, restrictions TEXT,
  eligible_products TEXT, usage_limits TEXT, original_url TEXT, currency TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','used')),
  used_at TEXT
) STRICT;

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  service TEXT NOT NULL,
  plan TEXT, sub_type TEXT, amount INTEGER, currency TEXT, frequency TEXT, renewal_amount INTEGER,
  start_on TEXT, trial_end_on TEXT, first_payment_on TEXT, renews_on TEXT, cancel_by_on TEXT,
  auto_renews TEXT, notice_days INTEGER, cancel_fee INTEGER, cancel_conditions TEXT,
  cancel_instructions TEXT, cancel_url TEXT, access_after_cancel TEXT, notes TEXT,
  -- "The user says they canceled" (canceled_at) and "the provider confirmed it"
  -- (cancel_confirmed_at) are separate facts.
  decision TEXT NOT NULL DEFAULT 'undecided' CHECK (decision IN ('undecided','keep','cancel')),
  decided_at TEXT, decided_for TEXT,
  canceled_at TEXT, cancel_confirmed_at TEXT
) STRICT;

CREATE TABLE returns (
  id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  retailer TEXT NOT NULL,
  item TEXT NOT NULL,
  order_number TEXT, amount INTEGER, currency TEXT, purchased_on TEXT, delivered_on TEXT,
  eligibility TEXT, window_starts_on TEXT, return_by_on TEXT, ship_by_on TEXT, dropoff_by_on TEXT,
  method TEXT, instructions TEXT, restrictions TEXT, policy_source TEXT, policy_checked_on TEXT,
  expected_refund INTEGER, followup_on TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started','requested','shipped','dropped_off','refund_pending','refunded','keeping')),
  requested_at TEXT, sent_at TEXT, received_at TEXT, refunded_at TEXT,
  refund_amount INTEGER, refund_on TEXT
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  label TEXT NOT NULL,
  date TEXT NOT NULL,
  basis TEXT NOT NULL CHECK (basis IN ('stated','calculated','suggested')),
  status TEXT NOT NULL CHECK (status IN ('upcoming','completed','canceled')),
  reminder_days TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (record_id, type)
) STRICT;
CREATE INDEX events_user_date ON events(user_id, date);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  category TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  due_on TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','done')),
  completed_at TEXT,
  postponed_to TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (record_id, type)
) STRICT;
CREATE INDEX tasks_user ON tasks(user_id, status, due_on);

CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  days_before INTEGER NOT NULL,
  remind_on TEXT NOT NULL,
  emailed_at TEXT,
  dismissed_at TEXT,
  UNIQUE (event_id, days_before)
) STRICT;
CREATE INDEX reminders_due ON reminders(remind_on, emailed_at);

CREATE TABLE documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id TEXT REFERENCES records(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'source' CHECK (kind IN ('source','confirmation')),
  filename TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'stored' CHECK (state IN ('stored','processing','extracted','failed')),
  extraction TEXT,
  ai_consent_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX documents_user ON documents(user_id, record_id);

CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  record_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  detail TEXT,
  before_state TEXT,
  undone_at TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX activity_record ON activity(record_id, id);
