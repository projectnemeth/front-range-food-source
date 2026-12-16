# No Show list

A family who misses a pickup gets a **pre-packed box at their next pickup** instead of
their order. The check-in app flags those families and prints a NO SHOW label for them.
Code: `src/lib/pickup/no-show.ts` (matching) and `src/lib/pickup/no-show-sheet.ts` (the tab).

## The No Show List tab is the master list

The list lives in a tab called **No Show List** in the registration workbook (the one
`PICKUP_SOURCE_SPREADSHEET_ID` names), one row per missed pickup:

| Row ID | Date missed | Name | ID# | Phone | Box given | Note |
| --- | --- | --- | --- | --- | --- | --- |
| ns-1a2b3c4d5e | 12/6/2026 | Jane Doe | R1234 | | 1/9/2027 | |

- **People fill in** Date missed (optional) and Name, and when they know them ID#, Phone
  and Note. The ID# makes the match exact; use it for spouses and wrong-name registrations.
- **A blank Box given** means the family is still owed a pre-packed box. Anything typed
  there takes them off the list; clearing it puts them back.
- **The app fills in** Row ID (leave it alone; copying it to another row is harmless, the
  copy gets a new one) and Box given. It also adds whole rows from *Show who didn't come*.
- **Deleting a row** takes that family off the list at the next refresh. Prefer filling
  in Box given, which keeps the history.
- The header row must stay exactly as above, or Refresh stops without changing anything.
- Old rows can be moved to another tab once they are used; the app reads only this one.

How the two sides stay in step:

- **Tab → app: manual.** Manage → No Show list → **Refresh from the No Show tab** shows a
  preview (new, edited, Box given, deleted, and rows it can't read), then **Apply**. The
  first refresh creates the tab if it is missing. Rows that can't be read are listed and left
  as they were. Refresh only writes when two reads of the tab agree, so it waits out
  someone typing or sorting.
- **App → tab: automatic.** Check-ins, *Take off list* and *Show who didn't come* are
  written in the background (after the request, and every 15 minutes from the worker),
  with back-off after a failure. The app never rewrites the tab: it adds rows at the bottom
  and fills in single Box given cells, finding each row by its Row ID. It checks the row
  again after writing; if the tab was sorted meanwhile, it says so on the card and writes
  again.
- The app keeps a working copy in Firestore (`noShowList`, server-only), so check-in stays
  fast and works through a Google outage.

## Where it shows

| Place | What staff see |
| --- | --- |
| Check-in list | A red **NO SHOW** tag, or a pink **Possible No Show** tag |
| Family page (check-in) | A red banner. No Show is ticked for them and locked. |
| Arrival label | A **NO SHOW - PRE-PACKED BOX** bar where pre-packed labels say PRE-PACKED PICKUP |
| Saturday sheets (A and B) | Page 1 and the meat page start with **NO SHOW: do not pack this order** |
| Packing iPad | The same warning above the family's name |
| Packing page | Listed under *Needs a look* |

The server checks the list again at check-in. So even an iPad with an out-of-date list
prints the NO SHOW label.

## How a family is matched

- **Same ID#**, when the tab's ID# column is filled in: flagged automatically.
- **Same name**, ignoring case, accents, spaces and punctuation: flagged automatically.
- **Similar name or same phone**: *possible*, until a coordinator confirms it or sets it
  aside. Similar means:
  - first and last name swapped;
  - an extra middle name or second surname;
  - one or two typos;
  - a shortened first name with the same last name.
- **By hand**: a coordinator opens the family on the check-in list. Under *Other actions*
  they use **Flag as No Show**, with a reason such as "spouse of a No Show". This covers:
  - spouses who registered under their own name;
  - families who used a different name.

A family on both the check-in list and the order form is matched by ID#. So the
coordinator's decisions carry over to packing. An order whose ID# isn't on the check-in
list is matched by name only.

## Next pickup only

A list entry counts for pickups after the date missed. When the family checks in with
their NO SHOW label, the entry is marked used, and they are no longer flagged. Entries are
never deleted: used or removed ones keep who, when and why. Every coordinator decision is
also written to `pickupAudit` (type `no-show`).

## Coordinator routine (Manage → No Show list)

1. **After a pickup**: press **Show who didn't come**. Untick anyone who called ahead,
   then add the rest. They go on the list with that pickup's date and are added to the
   tab as new rows. Pressing it twice adds nobody twice.
2. **Friday review**:
   - **This pickup** lists the flagged families and the possible matches. Open each one,
     then choose **Same family** or **Different person**.
   - Flag spouses and wrong-name registrations by hand.
   - **Not a No Show** clears a flag.
   - **Refresh from the No Show tab** first, so edits made in the sheet this week count.

The real list holds real names. It lives in the workbook and in Firestore only: never
commit it to this public repository.

## Practice

`npm run practice:load` puts three practice families on the list: one with the same name,
one with the same phone, and one with a typo. Use `npm run practice:no-shows` for practice
data loaded before this existed. Practice entries only ever match the practice pickup, and
`npm run practice:remove` deletes them. They are never written to the tab.

The sandbox (`npm run sandbox`) has no Google workbook: its No Show list is seeded straight
into Firestore, and Refresh there reports that Google isn't configured.
