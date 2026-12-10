# Sandbox: practice with fictional families

The sandbox runs the whole app on one Mac against a throwaway database filled with
made-up families. Use it to demo the app to the team, train volunteers, or try things
out. **Nothing in it touches the real database, the Google Sheet, or the real label
printer.** Every screen shows an orange "SANDBOX" bar so practice is never mistaken for
a real Saturday.

## Start it

On the Mac, in the project folder:

```
npm run sandbox          # start (keeps whatever you did last time)
npm run sandbox:reset    # throw everything away and start from fresh demo data
```

The first start takes a minute. When it is ready it prints the addresses to open:

- on the Mac: `http://localhost:3000`
- on iPads and phones on the **same Wi-Fi**: the `http://192.168.…:3000` address it lists

Press **Ctrl+C** to stop. The sandbox saves what you did and picks up there next time.

Needs Java 21 (`brew install openjdk@21`), like the emulator tests.

## Logins (sandbox only)

These accounts exist only inside the sandbox.

| Who | Email | Password |
| --- | --- | --- |
| Administrator / pickup coordinator | `sandbox-admin@example.test` | `Sandbox-Demo-2026!` |
| Families (24) | `family01@example.test` … `family24@example.test` | `Sandbox-Demo-2026!` |

## What is in it

- **24 fictional families** with addresses, phone numbers in the 555 range, and
  household sizes. A few joined recently.
- **Two past pickups** (the two distributions before the current one), closed, with
  orders marked packed. Pick them in the dashboard's batch menu.
- **The current pickup** (the next 1st/3rd Saturday whose ordering window has not
  closed), with ordering open and 16 orders. Families 03, 06, 09, 12, 15, 18, 21 and 24
  have not ordered yet: log in as one of them to show placing an order.
- **Packing** for the current pickup: 5 families packed on the iPad (one with an item
  left unticked, so "Needs a look" has something in it), 2 packed on paper, 1 started,
  the rest waiting. Print the Saturday sheets from *Saturday sheets & packing*.
- **Check-in list** for the current pickup with all 24 families.

## Things to try

| Demo | Where |
| --- | --- |
| Dashboard, orders, registered accounts | `/admin` |
| Open/close ordering, schedule the next pickup | `/admin/settings` |
| A family placing an order | log in as `family03@example.test`, then *Request food* |
| Print Saturday sheets (A or B) | `/packing/manage` |
| Pack a box on the iPad | `/pack` (pair the iPad from `/pickup/manage` first) |
| Saturday check-in | `/pickup/manage` → create a pairing PIN → open `/pickup` on the iPad and enter it |
| The guided tour | the **Help me** button in the footer |

### Labels

Check-in "prints" to a pretend label printer: the Terminal shows a line such as
`Sandbox label "printed": #101 · BLUE · …` and saves the label in
`.sandbox-data/labels/`. No paper comes out.

## What the sandbox does not do

- It does not send email (password resets and coordinator invitations are shown only in
  the Firebase emulator log).
- The Google Sheet attendance export is switched off.
- Dates follow the real calendar: as weeks go by, `npm run sandbox:reset` rebuilds the
  demo around the next pickup.
