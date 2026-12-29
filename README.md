# DEYLO

Deadlines, Expenses & Your Life Organized. *Don't lose money to forgetfulness.*

A free web app that keeps coupons, subscriptions and returns in one place, reads the dates out of
documents, and puts them on one calendar and checklist.

## Run it

Needs Node 24 or newer. There is no build step.

```
npm install
npm start
```

Open http://localhost:8790. No configuration is needed on your own computer.

To look around without signing up, choose **Try it without an account**, or open
http://localhost:8790/try. A trial has sample items, works fully, and can become an account that
keeps what you added. Otherwise it is erased after 7 days.

```
npm test            # accounts, workflows, documents, reminders, date rules
npm run typecheck
```

## What is optional

Copy `.env.example` to `.env` to change anything.

| Setting | Without it |
| --- | --- |
| `RESEND_API_KEY`, `MAIL_FROM` | No email is sent. Password resets and confirmations are written to `data/outbox`, and reminders appear only in My Account. The app says so where it matters. |
| `ANTHROPIC_API_KEY` | Documents are read on the server only. With it, people can choose, per document, to have Claude read it. The model (`claude-opus-5-6`) requires 30-day data retention at Anthropic. |
| `DATA_DIR` | Data goes in `./data`. **Move it out of OneDrive or any synced folder** before storing anything real: syncing a live database can corrupt it, and it uploads the encryption key along with the documents. |

Production also needs `NODE_ENV=production`, an `https://` `APP_URL`, and `ENCRYPTION_KEY`. Keep a
copy of that key: without it, uploaded documents can't be opened.

## Publish on Vercel

Vercel wipes a server's disk between requests, so there DEYLO keeps everything, encrypted documents
included, in a hosted [Turso](https://turso.tech) database. It refuses to start without one.

1. Create a Vercel project from this repository. `vercel.json` holds the settings.
2. In the project, open Storage and add a Turso database. It sets `TURSO_DATABASE_URL` and
   `TURSO_AUTH_TOKEN`. Pick the region nearest your functions: DEYLO makes many small queries.
3. Add two environment variables, each a different random value of 64 hexadecimal characters:
   `ENCRYPTION_KEY` (keep a copy somewhere safe) and `CRON_SECRET`.
4. Redeploy. Tables are created on the first request.

On Vercel, uploads are limited to 4 MB, and reminder emails go out once a day at 15:00 UTC.
Without `RESEND_API_KEY`, nobody can reset a forgotten password.

## How it is put together

- `src/server`: HTTP routes, security headers, static files, and the Vercel entry point
- `src/auth`: accounts, scrypt password hashes, sessions, reset and confirmation links
- `src/trial.ts`: sample items for trials, and erasing old trials
- `src/records/engine.ts`: one pure function that turns a record into its calendar events and tasks.
  Everything on the calendar and checklist comes from here, so nothing can be duplicated or orphaned.
- `src/records/records.ts`: saving, workflow steps, undo, dashboard
- `src/documents`: encrypted storage, text recognition, extraction rules, the optional Claude reader
- `src/reminders`: daily job for reminder emails and abandoned uploads
- `public`: the browser app (plain JavaScript modules and one stylesheet)
- `public/js/shared`: date and field rules used by both the browser and the server

Rules worth keeping:

- A date read from a document stays off the calendar until the person confirms it.
- Every value records whether it was typed, stated in a document, calculated, or suggested by DEYLO.
- "I canceled it" and "the provider confirmed it" are separate. So are requested, sent and refunded.
- Dates are calendar days (`YYYY-MM-DD`) in the person's timezone, never timestamps. Money is whole cents.

## Known limits

- The Claude reader and Resend email have never been run against the real services.
- On-server reading handles English only, works best on clear text, and can't read a PDF that is
  only a scanned image. Those can be uploaded as a PNG or JPG, or entered by hand.
- The Terms and Privacy pages are drafts and say so. They need an operator, contact details and
  legal review before the app is offered to the public.
