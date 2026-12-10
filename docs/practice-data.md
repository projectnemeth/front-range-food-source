# Practice data on the live site

Fictional families loaded into the live database so the team can rehearse a whole
distribution on the real site: real logins, real packing screens, real labels. It is all
removed with one command afterwards. (For an offline copy on one Mac, see
[sandbox.md](sandbox.md).)

```
npm run practice:status    # what practice data is there now
npm run practice:load      # add it
npm run practice:remove    # delete all of it
```

These need a Firebase key for the live project (Vercel keeps its copy sealed). In the
Firebase console: Project settings → Service accounts → Generate new private key. Save the
file in this folder as `practice-key.json` (git-ignored), and create `.env.practice`
(git-ignored) with:

```
NEXT_PUBLIC_FIREBASE_PROJECT_ID=frfs-8535b
GOOGLE_APPLICATION_CREDENTIALS=./practice-key.json
```

When practice is over, delete the key file and revoke the key (Google Cloud console →
IAM → Service accounts → the firebase-adminsdk account → Keys).

## What gets loaded

- **24 fictional families** with logins. Their emails are `practice-family01@example.test`
  … `practice-family24@example.test`; the shared password is generated on each load and
  written to `.practice-logins.txt` (git-ignored, never committed: this repository is
  public). Food bank IDs are `PRACTICE-01` … `PRACTICE-24`.
- **A practice pickup, Saturday Dec 5, 2026** (`PRACTICE pickup 2026-12-05` on the admin
  dashboard), ordering closed, with 16 orders. It uses a distribution Saturday that has
  already passed, because the packing import only accepts form responses for a real 1st
  or 3rd Saturday, and so it can never mix with a pickup still to come. It is not the
  app's current pickup; ordering settings are untouched.
- **A form-responses spreadsheet** for the same 16 families,
  `Practice form responses - Dec 5 (fictional).csv`, saved next to this project folder.
  Import it on Packing (date 2026-12-05) exactly as the real one is imported.
- **A check-in list, "PRACTICE Dec 5"**, with all 24 families (8 of them never
  ordered). Check-ins print real labels on the real printer. This list never reads from
  or writes to the Google Sheet: attendance export and list refresh skip any pickup
  marked `practice`.

## Rehearsal, start to finish

1. Admin dashboard: pick `PRACTICE pickup 2026-12-05`, look over the orders.
2. A practice family logs in and places an order. It goes into the real current pickup
   (only one pickup takes orders at a time); `practice:remove` deletes it.
3. Packing: date 2026-12-05, import the practice CSV, print layout A and B sheets.
4. Pack on the iPad (scan the sheet), record a paper sheet, mark one "needs a look".
5. Saturday: on the check-in screen choose "PRACTICE Dec 5", check families in, print
   labels, add a walk-up.
6. `npm run practice:remove`.

## What removal deletes

Practice logins and profiles, their phone/address/ID reservations, every order a
practice family placed (any pickup), the practice pickup, packing for 2026-12-05, and the
practice check-in list with its walk-ups, labels and request records. It never touches
anything else. The pickup audit log keeps its entries (it is an audit log).
