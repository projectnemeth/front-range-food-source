# Phase Two walkthrough: how a pickup works today

Notes from walking through the food bank's real process, started December 8, 2026. This answers milestone M0 and section 9 of the [Phase Two strategy](fulfillment-phase-two-strategy.md). The strategy gets revised once the walkthrough is finished.

## Step 1: The form (intake)

- **Who:** the executive director, the one dedicated staff member, opens the form, closes it and handles every exception.
- **Cycle:** distributions are on Saturdays. The form opens the Monday after a distribution, stays open about 7 days and closes Monday night or Tuesday morning before the next distribution. That leaves about 5–6 days to process orders and pack.
- **How families find it:** the church website today (the rock.org/foodbank page). The goal is frontrangefoodsource.org.
- **Choices:** sections by category: gluten-free, baby/infant/toddler, dry goods, produce, bread, meat, freezer. There are no per-item limits: families check whatever they want, and they get what the food bank has. The app's `/request` form already rebuilds these sections.
- **Notes:** free text is rare, because the form has almost no open text field.
- **Duplicates:** usually an accidental second submission. Reconciled by hand during Friday prep.
- **Late orders:** the form is closed and late orders are not accepted. By exception, the executive director sends a private link to a separate form and merges those responses during Friday prep.
- **Names:** families sometimes enter only a first name or the wrong last name. This happens especially with Hispanic families who have more than one last name.

### Wanted in the app's ordering form

1. Require both first and last name. *Already true:* `profileSchema` requires both, but it can't tell a wrong last name from a correct one.
2. Flag a second order from the same family, by phone or email, and let the family choose: replace the old order, keep the old one, or cancel the accidental one. *Partly true:* each account gets one order per pickup, and phone, address and food bank ID are each unique per account. A second submission returns the existing order. There is no "replace my order" or edit option yet.

## Step 2: Batching into a dated tab

- When the form closes, someone creates the dated tab (for example `10/17/2026`) as that distribution's batch of orders.
- **Made by hand.** A team member moves every response for that distribution into the dated tab manually.
- Believed to be copy-and-paste of whole rows, so the column A timestamp carries over (not yet confirmed).
- *Open:* Are rows edited there (fixed names, merged duplicates, late orders added)?

## Step 3: Stock and quantities

- **Every order is printed: 4–5 pages each.** About 70–100 orders per distribution.
- **"Shoppers"** (volunteers) walk the aisles with the printed orders and fill a box or boxes per family.
- **No inventory count.** Shoppers ration by eye: knowing there are about 100 orders, they judge how much of each item each family gets.
- **When:** shoppers pack boxes on Thursday and Friday (not Wednesday).
- **How:** each shopper takes one family's printout and fills that whole order. Shoppers do not go item by item across many boxes.
- **Pain points:** printing 4–5 pages per order. No other complaints about packing.

### Ideas from steps 1–3

- **Demand totals instead of stock counts:** the app counts how many families asked for each item ("62 of 95 asked for rice"), so shoppers ration with real numbers. No one has to count stock.
- **One-page packing slips** in shelf order to replace the 4–5 printed pages, without changing how shoppers work.
- **Edit or replace my order** in the app's ordering form, so families can fix their own duplicate orders.

## Step 4: Finished boxes

- Packed boxes (non-perishables) wait in the lobby, on tables sorted **alphabetically by first name**. Each table is labelled with its letter. Boxes are found by the name written on them.
- The printed order pages stay with the box. They include the family's perishable and meat pages.

### The packet carries the order from midweek to Saturday

- After the non-perishables are packed, **the whole printed order is taped onto the box.** It identifies the box and the family.
- On Saturday the shopper takes the whole packet off the box. They use it as a checklist for bread, produce and perishables, and **tear off the back page (meat) for the meat station.**
- So whatever replaces today's paper must still: (1) persist on the box from midweek packing (Wednesday–Friday) to Saturday; (2) identify the family at a glance; (3) work as a Saturday checklist for bread, produce and perishables; (4) have a meat section that can be torn off and handed to the meat team.

### Decisions on the Saturday sheet (December 9, 2026)

- **Shortages are not recorded.** "You get what you get": if 60 families ask for pasta and there are 50, ten don't get pasta, and shoppers try to give something similar instead. Nothing about shortages goes on the sheet or in the app.
- **Check-in on the app doesn't change.**
- **Pre-print every sheet on the main office printer**, as one PDF sorted alphabetically (first name, as on the box tables). Shoppers pack in the same order, so the top sheet goes with the next box. No printer in the pantry.
- **A tear-off meat section on plain paper isn't practical**: volunteers would rip it badly and won't have scissors.
- **Build and demo two versions:** (A) two pages per family, page 2 for the meat team, which is closest to what volunteers know; (B) one sheet on perforated Letter paper (about $19–22 per 500 sheets) with the meat section torn off along the perforation.
- **A QR code on every sheet.** The shopper takes the sheet at the start, scans it with the packing tablet, packs the dry goods from the screen, taps Done and tapes the sheet to the box.
- **No table letters on any paper.** Table letters are a Saturday-morning aid only, and tables are consolidated later in the morning.
- **Box count matters:** a family often gets more than one box. Record how many boxes the midweek packing took (the tablet asks at Done, and the sheet has a "Boxes: ___" blank). More is added on Saturday. Extra boxes: volunteers write the family name on each box and tape the packet to the first box only. That stays as it is: no extra labels.
- **Sheet details:** English only. The meat part gets a "Car #: ___" blank. Baby items (diapers, formula) are checkboxes on the tablet's dry list.
- **Only requested items are listed** (today volunteers see every item and pack the checked ones). To make the change clear: item counts in every heading ("pack 7 items"); empty sections say "Nothing requested" instead of disappearing; a "NEW: pack everything on this sheet" line for the first few distributions. Tablet ideas for later: progress ("8 of 12 packed") and a "3 items aren't ticked, finish anyway?" check on Done. Rollout: a before-and-after training page, and a few old printouts kept as backup for the first distribution.
- **Packing devices are paired once like the check-in iPads. Shoppers type a first and last name**, so the app records who packed each box and errors can be followed up for training.
- *Received December 9:* photos of one family's printed packet (contents not recorded here).

### What today's printed packet looks like

- It is the Google Forms printout of one response, about 5 pages, bilingual (English/Spanish). It includes contact and demographic fields packers don't need (address, email, phone, county, language, ethnicity).
- **Filler on purpose:** a page of empty boxes pushes the **frozen section onto the last page**. The form repeats **Total in Family** and **Full Name** right before the frozen section, so the torn-off meat page identifies the family and its size.
- **Handwriting:** the family name in marker on the cover and the meat page; "Boxes 1"; the household size circled; the **packer's name** on the cover (the tablet will record this); and **"Car #"** on the meat page, written on Saturday so the meat order can be matched to the family's car at check-in.
- **Form order and sections** (differs from the app's catalog): Row 2 Baby (diapers, formula; sizes/types as text); GF and vegan yes/no plus counts; infants count; kids' ages; free-text details. *Pantry:* pasta and sauce through pinto beans, then home goods (dishwasher detergent … conditioner). *Row 3 Snacks:* cat and dog food, treats, litter, snacks, candy. *Pantry (2):* baking, broth, spices, peanut butter, jelly, condiments, coffee (whole bean, ground, K-cups), tea, cereal, oatmeal, pancakes, syrup, hot chocolate. *Row 5:* drinks, energy drinks, juice. *Fresh and refrigerated:* bread, milk, eggs, other dairy, pastries, fresh fruits, fresh vegetables, non-dairy milk, juice. *Frozen meat and meals:* beef, chicken, fish, ham, turkey, pork, sausage, prepared meals, GF prepared meals, vegan prepared meals, frozen vegetables, frozen fruit, ice cream.
- "Row" headings match the physical shelf rows in the pantry. Which rows hold the plain "Pantry" sections is unknown, and not important yet.
- Cover text: orders are due Monday at 4 pm. Late orders and no-shows get one pre-packed box with no meat, bread or produce.

## Step 5: Saturday

- **Perishables (produce, bread, fridge) and meat are packed on Saturday, after the family arrives.**
- The family is checked in on the iPad. The arrival label prints at the executive director's station.
- She pulls each label and hands it to a Saturday shopper.
- The shopper finds the box by the alphabet table and pulls the printed pages out of it.
- The shopper packs the perishables. The meat page goes to the **meat station**, which fills the meat order and sets it on a table for the shopper to collect.
- The shopper takes the box, the perishables and the meat out to the car.

### Walk-ups

- Walk-ups get a generic pre-packed box. It is **intentionally light**, to encourage families to sign up so the food bank can plan for them.

## Step 6: No-shows

- Unclaimed boxes go back into the pantry. On Monday someone unpacks them and restocks the shelves.
- The family goes on a **no-show list**. To come off it they show up once and take a pre-packed (walk-up) box. At the next distribution they can get a full order again.

### More facts from steps 4–6

- **No single bottleneck on Saturday.** Produce/bread and meat take about the same time, so both teams finish together.
- **The no-show list** lives partly in the executive director's head and partly in a spreadsheet that gets printed.
- **The meat station needs paper:** packers take the sheet into the freezer and pack without going back to a screen.
- **Sorting by first name** is deliberate: the first name is the first thing on the label.

## Decisions (December 8, 2026)

| # | Idea | Decision |
| --- | --- | --- |
| 1 | Arrival label shows perishable/meat items | **No.** Keep the arrival label and the Saturday flow as they are. |
| 2 | Meat ticket printed at the meat station on check-in | **Not now.** Maybe a future version. |
| 3 | A much better printed order form, replacing the 4–5 pages per family | **Yes: top priority.** |
| 4 | Track the no-show list in the app | **Yes.** Built December 2026: the list is the No Show List tab in the registration workbook, and the app flags those families at check-in and on the packing sheets. See [No Show list](no-show.md). |
| 5 | Totals of what families asked for, to help rationing | **Yes.** |
| 6 | Digital dry prepacking: Thursday/Friday shoppers work from a tablet or phone instead of printed pages | **Yes (revised later on December 8).** Continue the Phase Two digital packing plan for the non-perishable, midweek packing. |

The printed form is still needed for the Saturday portion: produce and bread stay with the box, and meat goes into the freezer on paper. No stock counting: shoppers still decide quantities by eye, helped by the request totals.
