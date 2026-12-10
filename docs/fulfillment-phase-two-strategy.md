# Phase Two packing: strategy, design and plan

> **December 8, 2026: revised after the [process walkthrough](fulfillment-phase-two-walkthrough.md).** What still holds: **digital dry prepacking** (Pilot 2), where Thursday/Friday shoppers pack non-perishables from a tablet or phone instead of printed pages. What changed:
>
> - **No stock counting or stock-based allocation.** Shoppers judge quantities by eye. The app shows **totals of what families asked for** to help them ration.
> - **Saturday stays on paper.** Produce/bread and meat are packed after arrival from a **much better printed form** (meat goes into the freezer on paper). The arrival label and the Saturday flow don't change. The connected perishables queue and runner screens (Pilots 3 and M7) are on hold. A meat-station ticket is a possible future version.
> - **A no-show list in the app**, built from check-in attendance.
>
> - **No table letters on any paper or label** (sections below that mention a staging table on a label are superseded).
>
> Section 9 is answered in the walkthrough notes. Where the sections below conflict with this note, this note wins.

December 2, 2026. Planning only: no code changes. This document resets the Phase Two plan around the pickup app as it exists now. It builds on, and where noted replaces parts of, the [workflow specification](fulfillment-workflow-spec.md), the [implementation plan](fulfillment-implementation-plan.md) and the [status report](fulfillment-implementation-status.md).

## In one paragraph

Phase Two already has a solid engine: order and portion rules, safe concurrent claims, allocation math, and coordinator reconciliation. All of it is emulator-tested and switched off. What it lacks is a way for real data to get in and a way for real volunteers to use it. Today a coordinator would have to hand-type JSON manifests, staff Firebase user IDs, event IDs and one household at a time per item. The plan was also written for an Apps Script check-in that no longer exists. The recommendation:

1. Fold Phase Two into the hosted pickup app: same events, same paired iPads and phones, same Manage tab and printer.
2. Do the risky data work first: decode form choices into items, link responses to check-in rows, and allocate quantities for every item at once.
3. Prove that data with printed packing slips before asking anyone to pack on a screen.
4. Then go digital in three pilots: dry prepacking, then the connected arrival-to-perishables queue, then runner handoff.

## 1. Where Phase Two stands

| Area | Built (behind `FULFILLMENT_PHASE_TWO_ENABLED`, emulator-tested) | Missing |
| --- | --- | --- |
| Order model | Manifest with original requests, lines with stage (`advanceDry` / `afterArrival`) and storage class, portions, packages, holds, audit, operation receipts (`src/lib/fulfillment/model.ts`, `workflow.ts`, `store.ts`) | Walk-up standard box, partial handoff, closeout/restock |
| Dry packing | `/staff/fulfillment`: claim, shelf-ordered checklist, shortages/substitutions, pack to one staging position | Usable sign-in for volunteers, multiple positions, box labels |
| Coordinator setup | `/staff/fulfillment/coordinator`: events, staging positions, staff grants by UID, JSON manifest import (10 at a time) | Anything a coordinator could run on a Thursday night without a developer |
| Source data | Layout check and response-review CLI for the real `2025` response tab (39 columns, positional) | Live reader, choice decoding into items, link to check-in registrations |
| Quantities | Proportional allocation per item, approval, atomic apply to unstarted orders | All-items-at-once planning, choosing households automatically from decoded requests |
| Changes after packing starts | Full-order repack reconciliation, added/removed selections with stock accounting | Multi-order stock reductions |
| Arrival | `arrival` command in the domain | Any connection to check-in |
| Perishables / runners | Domain rules (`gather`, `handoff`) | Queue screen, runner screen |

About 4,300 lines across library, API and screens. The library is worth keeping. Most of the screens are not (section 6).

## 2. What changed since Phase Two was designed

1. **Apps Script is gone.** Check-in now runs in the same Next.js/Firestore app (`src/lib/pickup`). The planned signed bridge between Google and Firebase (HMAC keys, outbox inside Apps Script, retries across services) is no longer needed. A check-in and the start of perishable work can be linked inside one Firestore transaction.
2. **The pickup app already has the access model volunteers accept.** Paired iPads and phones never sign in. Coordinators sign in once and work from the Manage tab. Phase Two's per-packer Firebase accounts and UID grants would be a step backwards for volunteers.
3. **The pickup app already has events.** A dated source tab is enabled in Manage, and it can now be closed there. Phase Two invented a second, hand-typed event ID. There should be one event.
4. **The pickup app already has a packing station.** The "Packing station" tab lists arrivals and print status, and PrintNode prints arrival labels at the packing table. Phase Two's perishable queue is the natural upgrade of that tab, not a new app.
5. **Imports stay manual.** Coordinators press a button to refresh source data. Phase Two follows the same rule: no scheduled reads of the response workbook.

## 3. Brainstorm: the key choices

Each choice lists the options considered and the recommendation.

### 3.1 What to build first

| Option | Value | Risk |
| --- | --- | --- |
| A. Digital dry prepacking first (the original Phase 1) | Replaces the paper checklist at the shelves | Fails if the item data is wrong, and nobody finds out until volunteers are standing at shelves |
| B. Connected perishable queue first | Shortens the Saturday car wait; builds on check-in that already works | Needs per-household perishable lists, so it hits the same data problem |
| C. **Data first, proven on paper** | Item decoding, linking and allocation get checked by people reading printed slips, with no change to how they pack | Paper is a temporary detour |

**Recommendation: C, then A, then B, then runner handoff.** Every screen depends on correct per-household item lists. That is the part with real unknowns: free-text cells, labels containing commas, stock-based quantities, and two workbooks. Paper slips let the coordinator verify it before volunteers depend on it. If Saturday car waits are the bigger pain, B can come before A, because they share the same foundations.

### 3.2 Where the screens live

| Option | For | Against |
| --- | --- | --- |
| Keep separate React routes under `/staff/fulfillment` | Code exists | Second sign-in, second event model, second look and feel |
| **Tabs in the pickup station**: Check-in, Packing, Runner, Manage | One app, one pairing, one event picker; volunteers already know it | The station is vanilla JS under a strict CSP, so the existing React screens get ported, not reused |
| Rebuild the whole station in React | Modern component model | Rewrites check-in, which works and is well tested; high risk for no volunteer benefit |

**Recommendation:** tabs in the pickup station. Coordinator-only planning screens (item map, allocation) are large forms that are fine in React, so they can live at `/pickup/manage/...` and share the coordinator session and visual style.

### 3.3 Volunteer access

| Option | For | Against |
| --- | --- | --- |
| Per-volunteer Firebase accounts (current Phase Two) | Strong attribution | Account setup for every Saturday helper; forgotten passwords at 8 a.m. |
| **Paired device with a role, plus a "Who's packing?" name pick** | Same as check-in today; zero sign-in | A name is attribution, not security |
| Shared PIN per shift | Simple | One more secret to manage |

**Recommendation:** paired devices. Each pairing PIN gets a role (Check-in, Packing, Runner) chosen when the coordinator creates it. The device role limits what the server accepts. The volunteer picks or types a first name at the start of a shift, and it is recorded on each action for history. Anything that changes rules, quantities or holds still needs a coordinator session. Device revocation already exists.

### 3.4 Connecting check-in to perishable work

| Option | For | Against |
| --- | --- | --- |
| Apply the fulfillment `arrival` command inside the check-in transaction | Immediate; one write | A bug in fulfillment could block check-in, which is the one thing that must never fail |
| **Write an arrival record in the check-in transaction; a separate step releases work** | Check-in stays independent and atomic; replays are safe | One extra step to process |
| Cross-service bridge (old plan) | Not applicable | Apps Script is gone |

**Recommendation:** the check-in transaction also writes `fulfillmentArrivals/{arrivalId}` when the registration is linked to a fulfillment order. It is a small record with the registration, revision, line, number and vehicle. A second idempotent step applies it to the order (release perishables, show dry box locations). That step runs right after the response via `after()`, again whenever the packing screen refreshes, and from the daily cron. A held order shows "Arrived — on hold" instead of releasing work. Car-detail corrections update the same arrival revision. Reprints and advance labels never create arrivals. This keeps the original plan's guarantees, including exactly one perishable task per arrival, with far less machinery.

### 3.5 Getting item requests in

The item requests live in the **response workbook** (`2025` tab: one row per submission, items in columns X–AB and AG, baby needs in S–V, free text in W). Check-in reads **dated tabs** in a different workbook, with identity fields only. Options for linking them:

| Option | For | Against |
| --- | --- | --- |
| Join by Food Bank ID | Simple | IDs repeat; known unsafe |
| **Join by exact submission timestamp + ID, with review for anything else** | Timestamps are copied with the row, so an exact pair is a strong key | Depends on how the dated tabs are made (open question 1) |
| Read items from the dated tabs instead | One workbook | They don't contain item columns today |
| Move intake to the app's own order form (`/request`) | Structured items, no decoding, no linking | Changes the family-facing process; a separate decision |

**Recommendation:** read the `2025` tab when the coordinator presses a button (never on a schedule). Route rows to the pickup by the confirmed first/third-Saturday ordering window. Link each row to a check-in registration by exact timestamp + ID, and send everything else (no match, several matches, conflicting household size) to a review list. If the organization plans to move families to the app's order form, say so now: it removes decoding and linking entirely.

### 3.6 Turning checkbox text into items

Cells hold several choices, labels can contain commas, and families add free text. Splitting on commas is already known to be wrong.

**Recommendation:** an **item map** maintained in Manage. Each entry maps one exact form option label to an item, unit, stage (dry before pickup, or after arrival), storage (ambient/chilled/frozen) and shelf. Decoding matches the known option labels inside each cell, longest first. Whatever is left over becomes "unmatched text" for review and is never dropped. Options come from the Google Form itself (via the Forms API, or pasted once) so the map starts complete. Changing a map entry creates a new mapping version, and orders keep the version they were packed with (the model already records `mappingVersion`).

### 3.7 Quantities

The confirmed policy is that quantity depends on household size and current stock. The existing planner does one item at a time, with households typed in by hand. At 100–150 households and dozens of items, nobody can operate that.

**Recommendation:** one **allocation sheet** per pickup:

- one row per item: requesting households (counted automatically from decoded requests), people covered, and a stock field to type in;
- a proposed per-household quantity using the existing proportional math;
- an optional cap or minimum per item;
- reasons for overrides;
- one Approve button that releases all orders together.

This reuses `allocation.ts` and the atomic apply in `packing-allocation.ts` across all items. After release, changes go through the existing reconciliation.

### 3.8 Box identity and labels

**Recommendation:** print dry box labels on the existing PrintNode label printer, using a new ZPL layout next to the arrival label. Box labels show the pickup date, household name, a short order code, "Dry 1 of 2" and the staging table. The printed count is a convenience; package IDs stay stable if a box is added. A failed print falls back to a handwritten code shown on screen. QR codes are optional later and never reveal household data.

## 4. Design: a pickup week end to end

| When | Who | What happens | Screen |
| --- | --- | --- | --- |
| Tuesday, form closes | — | Responses stop for this pickup | — |
| Tue–Wed | Coordinator | Enable the dated tab (as today), press **Refresh source data** for check-in, then **Load item requests** for packing. Review unmatched text, link problems, repeated IDs and household-size conflicts | Manage → Pickup event; Manage → Item requests |
| Wed–Thu | Coordinator | Count stock, fill the allocation sheet, approve. Orders are released | Manage → Allocation |
| Thu–Sat a.m. | Packers on paired "Packing" devices | **Dry prepack.** Tap Start next dry order, walk shelves in order, record shortages, choose box count, print box labels, place at a table position | Packing → Prepack |
| Before doors open | Coordinator | Overview: dry staged / not started / exceptions. Print the paper fallback roster | Manage → Overview |
| Saturday, car arrives | Greeter (unchanged) | Search, check in and print the arrival label (unchanged). Arrival record written in the same transaction | Check-in |
| Seconds later | Packers | **Perishables queue**, oldest arrival first: Blue/Orange, number, vehicle, perishable checklist, dry box locations | Packing → Arrivals (replaces today's arrivals list for managed events) |
| Parallel | Runner | Gathers dry boxes and finished perishable bags, confirms each, confirms household and car number, **Handed over** | Runner |
| Walk-up | Greeter | Unchanged pre-packed walk-up; assigns one standard box with contents recorded as standard, not itemized | Check-in |
| After close | Coordinator | No-shows: dry boxes listed for unpack/restock with a disposition per box; unreleased perishables simply close. Close the event (the new Close event button) | Manage → Closeout |

### Roles

| Role | Signs in? | Can |
| --- | --- | --- |
| Check-in device | Paired | Check in, walk-ups, print (unchanged) |
| Packing device | Paired | Claim/pick/pack dry; claim/pick/pack perishables after arrival; print box labels |
| Runner device | Paired | See ready orders, gather, hand over |
| Coordinator | Signed in | Everything above, plus item map, imports, allocation, holds, approvals, reconciliation, closeout |

A device can hold more than one role on small Saturdays. The pairing screen gets role checkboxes.

### Data changes

- `fulfillmentEvents/{pickupEventId}`: keyed by the pickup event instead of a typed ID. Holds the mapping version, allocation status, staging positions and a per-event "managed" switch.
- `fulfillmentItems/{itemKey}`: the item map (form label → item, unit, stage, storage, shelf, active).
- `fulfillmentOrders`: keeps today's shape. Adds `pickupRegistrationId`, the link to check-in.
- `fulfillmentArrivals/{arrivalId}`: written by the check-in transaction; processed once.
- `pickupDevices/{id}.roles`: an array; defaults to `["checkin"]`, so existing devices are unaffected.
- Staff grants by UID: kept for coordinators only. Packers and runners move to device roles.

### Screens (new or changed)

1. Manage → **Item map**: table of form options with unmapped ones on top; edit item, unit, stage, storage, shelf.
2. Manage → **Item requests**: load button, counts, review list (unmatched text, link problems, conflicts) with Resolve actions.
3. Manage → **Allocation sheet**: one row per item, stock input, proposed quantity, override with reason, Approve all.
4. Manage → **Overview**: progress tiles, exceptions, paper fallback, closeout.
5. Packing → **Prepack** and **Arrivals**: claim-next, shelf-ordered checklist with large buttons, box count and position, label print.
6. **Runner**: ready-to-gather list by car number, package checklist, handoff.
7. Pairing: role checkboxes on Create pairing PIN.

Mockups should follow the station's existing visual language (logo navy, leaf green, large touch targets).

## 5. Specification

The 23 acceptance scenarios in the [workflow specification](fulfillment-workflow-spec.md#delivery-phases-and-acceptance) still apply, except anything that assumed Apps Script. These requirements are added or changed:

**Events and access**
- R1. A fulfillment event is created from an enabled pickup event; no event ID is ever typed. Closing the pickup event pauses claims and moves the event to closeout.
- R2. Packing and runner actions require a paired device with that role. The server rejects them otherwise, even for a valid check-in device. Coordinator actions require a coordinator session.
- R3. Every volunteer action records the device and the shift name entered on it.

**Source and decoding**
- R4. Item requests load only when a coordinator presses a button. The header layout is checked first (existing preflight); a layout change blocks loading with a clear message.
- R5. Every request cell is preserved verbatim. Known option labels become item lines. Leftover text becomes an "unmatched" review item. Nothing is silently dropped, and nothing is split on commas.
- R6. Each response links to exactly one check-in registration by exact timestamp + ID, or goes to review. Repeated IDs keep the existing review rules.
- R7. Reloading is idempotent. Changes to orders that have started packing go to reconciliation, never overwrite work.

**Quantities**
- R8. The allocation sheet covers every decoded item for the event. Proposals use the existing proportional rule. Overrides need a reason. Approval releases all orders in one atomic step or none.
- R9. A zero allocation stays visible on the order as "No stock allocated" (existing behavior).

**Packing**
- R10. Dry work can start only after allocation approval. Perishable work can start only after a processed arrival (existing server gate).
- R11. Box labels print through the configured PrintNode printer. A print failure never blocks recording the box; the screen shows a code to write by hand.

**Arrival**
- R12. Check-in of a linked registration writes exactly one arrival record in the same transaction. Retries, reprints and advance labels write none. Corrections bump the revision.
- R13. Processing an arrival is idempotent. It releases perishables once, and never revives cancelled, departed or closed orders. An unprocessed arrival older than 30 seconds shows on the packing screen as "Arrival pending — processing".
- R14. A fulfillment failure can never fail or delay a check-in or an arrival label.

**Handoff and closeout**
- R15. Handed over requires every package on the final manifest to be gathered, the household confirmed, and the car number shown.
- R16. Closeout lists every staged box without a handoff, and needs a disposition per box before the event can close.

**Fallback**
- R17. The paper roster (order code, household, box count and positions, perishable list) can be printed at any time. Switching an order to paper is recorded and blocks digital claims on it until reconciled.

## 6. Reuse, rework, retire

| Keep as is | Rework | Retire |
| --- | --- | --- |
| `model.ts`, `workflow.ts`, transactional `store.ts` (claims, receipts, versions) | `DryPacking.tsx`: port the interaction design into the station's Packing tab; drop Firebase sign-in and event-ID entry | HMAC/Apps Script bridge plan (never built) |
| `allocation.ts`, `packing-allocation.ts` | Coordinator workspace: replace JSON import, UID grants and per-household allocation entry with the item map, item requests and allocation sheet | Packer/runner Firebase grants (coordinators keep theirs) |
| `reconciliation*.ts` | `form-response-review.ts`: from CLI to the live reader behind the Load button | Typed fulfillment event IDs |
| `source-preflight.ts`, `pickup-window.ts` | `arrivalBridge` actor becomes an internal processor | |

## 7. Implementation plan

Each milestone ends with tests (unit, emulator, UI harness, browser) and a short walkthrough. Nothing reaches families until its pilot gate. Sizes are relative: S ≈ one focused session, M ≈ two or three, L ≈ four or more.

| # | Milestone | Size | Depends on | Exit gate |
| --- | --- | --- | --- | --- |
| M0 | **Decisions and site facts (you).** Answer section 9; get the Form's option list and a shelf/table map; observe or describe one pickup | — | — | Answers recorded in this doc |
| M1 | **Foundations.** Fulfillment event keyed to pickup event; device roles on pairing; shift-name prompt; managed-event switch; feature flag stays off by default | M | M0 | Existing check-in tests unchanged; emulator tests for role enforcement |
| M2 | **Item map and item requests.** Manage screens; live reader for the `2025` tab on button press; decoding; linking to registrations; review list | L | M1 | Against a fictional workbook copy: every cell preserved, unmatched text surfaced, reload idempotent, layout drift blocks |
| M3 | **Allocation sheet.** All items at once; stock entry; overrides; atomic release | M | M2 | 150 households × 40 items fits in one apply (batched writes if needed); totals never exceed stock |
| M4 | **Pilot 1: paper slips.** Per-household packing slip in shelf order (reusing the measured Letter print renderer) plus box labels | S–M | M3 | **One real pickup packed from printed slips.** Coordinator confirms slips match what families asked for. Fix decoding/map until they do |
| M5 | **Pilot 2: digital dry prepack.** Packing tab: claim next, checklist, shortages, boxes, positions, labels; Overview; paper fallback | L | M4 | A few volunteers pack a subset digitally with paper backup; no lost or duplicated boxes |
| M6 | **Pilot 3: connected arrivals.** Arrival record in check-in transaction, processor, Arrivals queue with dry box locations, perishable checklist | M–L | M5 (or M3 if Saturday waits are the bigger pain) | Fault tests (crash between write and process, duplicate taps, reprints, corrections, held orders); live Saturday with coordinator watching |
| M7 | **Runner, walk-ups, closeout** | M | M6 | Missing-box handoff blocked; standard-box walk-up; no-show restock dispositions |
| M8 | **Release.** Outage drill, Safari/iPad multi-week check, rehearsal, enable per event | S | M7 | Coordinator runs a full rehearsal unaided |

Within milestones, work goes contract → domain/store (emulator tests) → API → screen (UI harness + screenshots) → docs. Pushes deploy production, so every milestone keeps Phase Two behind the flag and a per-event switch until its pilot.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Form labels drift (a choice is renamed) | Unmatched text is surfaced, never dropped; layout preflight blocks column moves; map versioning |
| The two workbooks don't line up | Exact timestamp + ID join with review; open question 1 may give a better key |
| Allocation sheet too slow to fill on a weeknight | Proposals pre-filled; only stock counts are required input; copy last pickup's stock as a starting point |
| Fulfillment bug blocks Saturday check-in | Arrival processing is separate from check-in (R14); per-event switch to turn Phase Two off mid-event; paper roster |
| Volunteers find the screen slower than paper | Paper pilot first; measure; one-tap normal path; claim-next instead of browsing |
| Firestore transaction limits at release time | Batch release in chunks, each atomic and idempotent, with a visible progress count |
| Shared Wi-Fi dead spots at shelves or coolers | Writes need connectivity (spec rule); site Wi-Fi check in M0; paper fallback |

## 9. Decisions needed from you

1. **How are the dated check-in tabs made?** Are rows copied by hand from the `2025` response tab, filtered automatically, or entered separately? This decides how responses link to check-in.
2. **Is the Google Form staying?** The app already has a family ordering form (`/request`). If families will move to it, decoding and linking disappear and the plan gets much smaller.
3. **Which hurts more today: Friday/Saturday-morning prepacking, or cars waiting on Saturday for perishables?** This decides whether Pilot 2 (dry) or Pilot 3 (arrivals) comes first.
4. **Volunteer access:** are paired devices plus a typed first name acceptable for packers and runners? (Recommended.)
5. **Stock counts:** who counts stock, and when — the day before, or the morning of?
6. **Labels:** should dry box labels use the same label printer as arrival labels, and is one printer enough for both on a busy morning?
7. **Scale check:** roughly how many item choices are on the form, and how many boxes does a typical household get?
