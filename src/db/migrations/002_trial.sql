-- A trial is a real, private account with no email or password. It is erased after a week.
ALTER TABLE users ADD COLUMN is_trial INTEGER NOT NULL DEFAULT 0;
-- Made-up records shown during a trial. They are removed when the trial becomes an account.
ALTER TABLE records ADD COLUMN sample INTEGER NOT NULL DEFAULT 0;
