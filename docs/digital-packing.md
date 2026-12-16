# Digital dry packing and Saturday sheets

Built December 9, 2026, following the [process walkthrough](fulfillment-phase-two-walkthrough.md). Off until `PACKING_ENABLED=true` is set. It also needs hosted pickup (`PICKUP_HOSTED_ENABLED=true`), because it uses the pickup station's paired iPads and coordinator sign-in. It is separate from the older Phase Two staff screens under `/staff/fulfillment`, which assumed stock allocation; nothing here depends on them.

## The week

1. **After the form closes, coordinator (`/packing/manage`, or the "Saturday sheets & packing" card in pickup Manage).** Download the responses spreadsheet's form responses tab (currently `2025`) as CSV (File → Download → Comma-separated values) and choose the file. The page keeps only responses whose timestamp falls in the chosen distribution's ordering window, and it blanks the address, county, email, phone, language and ethnicity columns before anything leaves the computer. The server blanks them again. Importing again later is safe (see below).
2. **Print.** Both layouts are two pages per family on plain paper; page 2 goes to the meat team. **A (digital)** lists the dry goods on page 1 only as a small backup list, because they're packed on the iPad. **B (paper)** lists them as a tick-box checklist with "Boxes" and "Packed by" lines, for volunteers who'd rather use a pen; its QR code still works, so iPad packers can use the same sheets. (The team chose two pages over the perforated single sheet on December 10, 2026.) One print job, alphabetical by name as typed, which puts the first name first. The page warns on screen if any sheet is too long to fit.
3. **Thursday/Friday, packers on paired iPads.** Take a sheet and scan its QR code with the iPad camera; it opens `/pack?c=CODE`. The packer can also type the four-character code printed under the QR. The first time, the packer types their first and last name; the iPad remembers it until someone taps "Not you?". The screen shows only the family's dry items (baby items with diaper size and formula, pantry, snacks & pets, baking & breakfast, drinks), with a running count ("8 of 12 packed"). The packer ticks items into the box, sets the box count and taps Done. If anything is unticked it asks "N items aren't ticked: … Finish anyway?". Then: write the name on every box and tape the sheet to the first box.
3b. **Packing on paper (layout B).** Whoever holds the sheet packs that family, so iPad and paper packers never double up. A paper packer ticks each item, writes the box count and their name, tapes the sheet to the first box and puts the boxes on the done table. Someone with a paired iPad records them: on the scan screen, tap "Record paper sheets" (the iPad stays in that mode until switched back), scan the sheet on each box, copy the box count and name, optionally tap any item left unticked, and tap "Record as packed". The coordinator page also has "Mark packed on paper" for each family not yet packed. Paper records show "on paper" on the coordinator page; items noted as unticked appear under "Needs a look".
4. **Saturday** is unchanged and on paper: the fresh checklist on page 1, and page 2 to the meat team. Check-in is unchanged.

## What the coordinator page shows

Families packed out of the total, and boxes so far. Each family's dry, fresh and meat item counts, and who packed or opened it. A "Needs a look" list: possible duplicates (same Food Bank ID or name), conflicting names or household sizes, items the app didn't recognize, nothing requested, orders placed on the window's first or last day, orders finished with unticked items, orders changed after packing, and orders no longer in the file. Request totals: how many families asked for each item. There are no stock counts or allocations.

## Re-importing

Orders are matched by distribution date and response row number.
- Unchanged rows are left alone.
- A changed row that hasn't been packed is updated.
- A changed row that has been packed keeps its packing record and is flagged "changed after packing". Packing it again on the tablet clears the flag.
- A row missing from the new file is flagged, not deleted, and is left out of printing and totals.

Codes never change once issued. Don't sort or delete rows in the responses tab between imports: rows are matched by position.

## Pieces

| Path | What it is |
| --- | --- |
| `src/lib/fulfillment/order-sheet.ts`, `form-choices.ts` | Response → per-family sheet; choice decoding ([source mapping](fulfillment-source-mapping.md)) |
| `src/lib/packing/csv.ts` | CSV reader (quoted commas and line breaks) |
| `src/lib/packing/model.ts` | Codes (no look-alike characters), schemas, re-import plan |
| `src/lib/packing/store.ts` | Firestore: `packingOrders/{code}`, `packingDays/{date}` (server only; rules deny clients) |
| `src/lib/packing/print.ts`, `src/app/packing/print/route.ts` | Printable sheets, layouts A (digital) and B (paper), QR codes (`qrcode` package) |
| `src/app/api/packing/route.ts` | API: import and summary (coordinator); order, start, finish, paper (paired iPad or coordinator) |
| `src/app/pack/` | Packing tablet screen |
| `src/app/packing/manage/` | Coordinator page |

Tests: `tests/packing.test.ts` (unit), `tests/packing-store.test.ts` (emulator: real sign-in, real paired device, routes, rules), `npm run test:packing:browser` (screens, with the API mocked). All use fictional families.

## Before switching it on

- Option labels were checked against the live form on December 9, 2026. If the form's options change, update `src/lib/fulfillment/form-choices.ts`; until then a new or reworded option still prints, flagged "(check)". Row 2's "Other" write-in always prints that way.
- Confirm the responses tab's header row matches `src/lib/fulfillment/form-response-headers.json` (the import refuses a file that doesn't). The live form's questions are in the same order, but the sheet itself wasn't readable from here.
- Decide whether to print A, B, or B only on weeks with paper packers. Both print today.
- Set `PACKING_ENABLED=true` in Vercel Production and deploy. Pair the packing iPads in pickup Manage → iPads & phones, the same as check-in iPads.
- Try it end to end once with a real CSV and a test print before a real distribution.

## No Show families

Built December 2026: see [No Show list](no-show.md). A family on the list gets a pre-packed box instead of its order. Its Saturday sheets start with **NO SHOW: do not pack this order**, the packing iPad shows the same warning, and the packing page lists it under *Needs a look*. Orders are matched to check-in families by ID#, otherwise by name.

## Not built

- A Google Sheets reader. Imports are a manual CSV upload by design.
- Photos of packed boxes.
