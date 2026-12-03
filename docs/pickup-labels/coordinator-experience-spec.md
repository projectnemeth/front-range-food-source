# Pickup coordinator experience — brainstorm and specification

Status: implemented on `codex/hosted-pickup-pilot` (build `hosted-2026-12-02.1`).
Companion: [implementation plan and self-review](coordinator-experience-implementation.md).

## 1. What is wrong today

Observed at `/pickup/manage` after a successful sign-in (screenshot, 2026-12-02):

| # | Problem | Why it hurts |
|---|---------|--------------|
| P1 | After signing in, the page still shows the email/password form with "Signed in. Open coordinator tools below." | Success looks like failure. People sign in twice. |
| P2 | "Open coordinator tools · Open staff check-in" are plain text links in a sentence. | Nothing reads as a button, so nobody knows where to go next. |
| P3 | Revisiting `/pickup/manage` while signed in shows the empty sign-in form again. | Nobody can tell whether they are signed in. |
| P4 | "Add another coordinator" shows for every coordinator, but only administrators may use it. It also fails if the person has no account yet ("Create this person's Firebase account first"), and the page never says how to do that. | It's the main way to add a user, and it's a dead end. |
| P5 | No list of who has access, and no way to remove anyone without editing Firestore. | Access only ever grows, and nobody can audit it. |
| P6 | Coordinator tools sit in a collapsed `<details>` at the bottom of the pickup list, below "Print ahead of pickup". | The most important setup work is the hardest thing to find. |
| P7 | Moving between staff check-in and coordinator tools means editing URLs (`?coordinator=1`) or going back to `/pickup/manage`. | Switching modes is guesswork. |
| P8 | "Sign out of coordinator tools" leaves you on the same form. Nothing on the check-in screen shows who is signed in. | On a shared iPad, a coordinator can stay signed in without anyone noticing. |
| P9 | The page uses the food-ordering app's chrome (language switcher, generic card, yellow autofill) instead of the pickup station's look. | It feels like a different product from the check-in screen. |

## 2. Brainstorm

### Who uses this
- **Volunteer (device).** Never signs in. Uses a paired iPad or phone at `/pickup`. Needs check-in and packing, nothing else.
- **Coordinator.** Runs a pickup day. Before pickup they check setup, choose this week's tab, import households, pair iPads and resolve duplicates. During pickup they often check people in too. After pickup they sync attendance.
- **Administrator (owner).** Everything a coordinator does, plus deciding who else is a coordinator.

### Options considered for where coordinator tools live

1. **Separate React dashboard at `/pickup/manage`**, with a link to check-in.
   Gives a clean split, but duplicates about 400 lines of tested setup, import, device and attendance logic that already lives in the staff screen. Duplicate resolution also has to stay next to the household it belongs to, so coordinators would still bounce between two apps. Rejected.
2. **Keep the `<details>` panel and just restyle it.** Cheap, but doesn't fix P6 or P7. Rejected.
3. **One pickup workspace with a third "Manage" tab next to "Car-line check-in" and "Packing station". Chosen.**
   - Volunteers see two tabs. Coordinators see three, so switching modes is one tap.
   - The existing, tested setup code moves into a full-width panel instead of being rewritten.
   - `/pickup/manage` becomes what its URL implies: the sign-in door. It forwards you inside as soon as you're signed in.

### Options considered for adding a user
- **Grant only to existing accounts** (current behavior). Fails for exactly the people being added: new volunteers who never placed a food order.
- **Admin sets a temporary password.** Means passwords get shared over text messages. Rejected.
- **Admin enters an email. If no account exists, the server creates one and Firebase emails a "set your password" link. Chosen.** It uses Firebase Auth's built-in reset email, so there's no new email provider or template. If sending fails, access is still granted and the admin is told to have the person use "Forgot password?" on the sign-in page.

### Options considered for sign-out
- After signing out, go to `/pickup`. That's right on a paired iPad (back to volunteer check-in) but wrong on a coordinator's laptop, which isn't paired and would land on "Set up this church iPad".
- **Chosen:** go to `/pickup` when this browser is a paired device, otherwise to `/pickup/manage?signedOut=1`, which confirms the sign-out.

## 3. Specification

### 3.1 Addresses

| Address | Who | Behavior |
|---------|-----|----------|
| `/pickup` | Everyone | Pickup workspace. Unpaired, signed-out browsers see the pairing gate. Signed-in coordinators get the extra Manage tab, even on a paired iPad. |
| `/pickup?coordinator=1` | Coordinators | Same workspace, opening on the Manage tab and skipping the pairing gate. Without a valid coordinator session the server redirects to `/pickup/manage` (unchanged). |
| `/pickup/manage` | Coordinators | Sign-in door only. If already signed in, it immediately forwards to `/pickup?coordinator=1`. |
| `/pickup/manage?signedOut=1` | Coordinators | Sign-in door with a "You're signed out" confirmation. Does not auto-forward. |

### 3.2 Sign-in door (`/pickup/manage`)
- **On load:** call `GET /api/pickup/session`.
  - 200 → show "Opening the coordinator workspace…" and `location.replace("/pickup?coordinator=1")`.
  - 401 → show the form.
  - Any other status → show the form plus the server's message, so setup errors still surface.
  - With `?signedOut=1`, skip the check and show the confirmation instead.
- **Form:** email, password (with a "Forgot password?" link to `/forgot-password` next to it), and a full-width primary **Sign in** button.
- **On success:** the button changes to "Opening workspace…" and the page goes to `/pickup?coordinator=1`. The form never comes back.
- **Errors** appear in a live status region, red, above the button:
  - 403: "This account doesn't have pickup coordinator access yet. Ask a pickup administrator to add you from Manage → Coordinators."
  - Empty or non-JSON responses keep the existing message, which includes the HTTP status.
- **Footer:** "Volunteers don't sign in — open /pickup on a paired iPad or phone." Also "Server status" (`/api/pickup/health`).
- Uses the pickup station's visual design (§4), not the food-ordering app's container or language switcher.

### 3.3 Workspace header (all `/pickup` screens)
- Left: brand mark, "Front Range Food Source", and "Pickup station" underneath.
- Right, for a device: the device-name pill (unchanged).
- Right, for a coordinator: a pill reading "<email> · Administrator" or "<email> · Coordinator", plus a **Sign out** button.
- Sign out calls `POST /api/pickup/session {action:"logout"}`, then goes to `/pickup` if this browser is paired, otherwise `/pickup/manage?signedOut=1`.

### 3.4 Tabs
- `Car-line check-in` · `Packing station` · `Manage`. Manage appears only when `getStation` reports `admin: true`.
- They're the same segmented control already used by staff. The selected tab has `aria-pressed="true"`.
- `?coordinator=1` opens on Manage. Otherwise check-in opens first.
- The car-line toggle and check-in toolbar are hidden on Manage. The event picker stays, because setup uses it.
- The "Coordinator sign-in" footer link only shows when the browser is not signed in as a coordinator.

### 3.5 Manage tab
A full-width grid of four cards, in the order they're used on a pickup day:

1. **This week's pickup.** Loads its checklist automatically the first time Manage opens. Has three numbered steps:
   1. *Connections:* the readiness checklist (Firebase, Google workbook, PrintNode, Attendance), each with a Ready / Needs setup chip and a "Check again" button.
   2. *Pickup event:* source tab picker, staff-facing name, "Enable this pickup event", "Preview import" (existing behavior and confirmations).
   3. *Households:* "Refresh source data" and when it was last imported.
2. **iPads & phones.**
   - Device name field and a **Create pairing PIN** button.
   - When a PIN is made, it shows in large spaced digits with a live expiry countdown and the instruction: "On the iPad or phone, open <this site>/pickup and enter this PIN."
   - Below that, the list of authorized devices, loaded automatically: name, paired date, last used, and a **Remove** button. Removed devices are listed last and greyed out.
3. **Coordinators.**
   - *Administrators* see:
     - An email field and an **Add coordinator** button.
     - A list of administrators (labeled "Administrator — always has access", with no remove button).
     - A list of active coordinators, each with a **Remove access** button.
   - *Coordinators* see a short note: "Only administrators can add or remove coordinators."
4. **Attendance in Google Sheets.** The existing "Sync attendance now" and "Turn on automatic sync" buttons, with the result shown inline.

**If the session expires** while on Manage, coordinator calls return 401. The Manage tab then shows a banner, "Your coordinator sign-in has expired," with a **Sign in again** button that goes to `/pickup/manage`.

### 3.6 Adding and removing coordinators (server)
New `/api/pickup` coordinator methods. All of them require `owner` (an ADMIN user); otherwise they return 403.

- **`listCoordinators()`** → `{ administrators: [{uid,email,name}], coordinators: [{uid,email,name,grantedAt}] }`. Lists active grants only. Emails come from Firebase Auth via `getUsers`, in batches of 100.
- **`grantCoordinator({email})`**
  - Normalizes the email to lowercase.
  - Existing account: if it's disabled, return 409. Otherwise set `pickupCoordinators/{uid}` `{active:true, grantedBy, grantedAt}`.
  - No account: create one with `adminAuth.createUser({email})`, grant access, then send Firebase's password-reset email through the Identity Toolkit `accounts:sendOobCode` endpoint, using the public web API key.
  - Returns `{created, emailSent, message}`.
- **`revokeCoordinator({uid})`** → sets `{active:false, revokedBy, revokedAt}`. Administrators can't be revoked here; their access comes from the ADMIN role.

The old `grant` and `revoke` actions on `/api/pickup/session` are removed, so there's one way to manage access. `GET /api/pickup/session` returns `{owner, email}`.

`getStation` adds `owner` (boolean) and `email` (string or null) for coordinator sessions. `listDeviceAccess` adds `lastSeenAt`, sorted with active devices first, newest first.

### 3.7 Unchanged
- Every server-side authorization check.
- Cookie names, lifetimes and scopes.
- The device pairing protocol.
- Offline outbox and check-in behavior.
- Labels and printing.
- Phone layout rules, apart from the extra tab.

### 3.8 Acceptance criteria
1. A successful sign-in never shows the sign-in form again. It lands on the Manage tab.
2. Opening `/pickup/manage` while signed in goes straight to the workspace.
3. A coordinator can switch between Check-in, Packing and Manage in one tap, and back.
4. A volunteer device never sees the Manage tab or the Sign out button.
5. An administrator can add a coordinator by email whether or not that person already has an account, see who has access, and remove access.
6. A non-administrator coordinator can't call the grant, revoke or list methods: the server returns 403.
7. Signing out on a paired iPad returns to volunteer check-in. On an unpaired browser it shows the signed-out confirmation.
8. Existing unit, UI and browser tests pass, updated only where element names changed.

## 4. Design

### Visual language
The design extends the pickup station's existing palette, so sign-in and workspace look like one product.

| Token | Value | Use |
|-------|-------|-----|
| Forest | `#173e34` | Header, headings, text |
| Pine | `#22634e` | Primary buttons, selected tab |
| Sage | `#edf3e5` | Hover and subtle fills |
| Cream | `#f5f6ef` | Page background |
| Wheat | `#e5edba` | Identity pill, highlights |
| Line | `#d6dfd4` | Card borders |
| Alert | `#a2321f` / `#fbeae6` | Errors and "Needs setup" |

- **Brand mark:** a 36 px rounded square in Pine, holding a white sprout above a box line ("food that grows, packed to go"). It's an inline SVG, so no asset request is needed under the page's CSP.
- **Type:** system UI stack. Headings in Forest with -0.5px letter spacing. Card titles are 20 px and 700 weight.
- **Cards:** white, 1 px Line border, 16 px radius, and a soft shadow `0 1px 2px rgba(23,62,52,.06), 0 8px 24px rgba(23,62,52,.06)`.
- **Steps:** a circled step number (28 px, Sage fill, Pine text) next to each step title.
- **Status chips:** pill-shaped. "Ready" is Pine on Sage. "Needs setup" is Alert on its tint.
- **PIN display:** 44 px tabular digits split 3·3, in a dashed Pine-bordered panel, with the countdown underneath.
- **Sign-in door:** the full-width Forest band with the brand mark, the card centered and overlapping the band, and the footer note below.

### Wireframes

Sign-in door:
```
┌──────────────────────────────────────────────────────────┐
│ [▣] Front Range Food Source                               │  ← Forest band
│     Pickup coordinators                                   │
│        ┌────────────────────────────────────────┐         │
└────────│ Sign in to manage pickup               │─────────┘
         │ Use your Front Range Food Source acct. │
         │ Email     [______________________]     │
         │ Password  [______________________]     │
         │                     Forgot password?   │
         │ [            Sign in             ]     │
         └────────────────────────────────────────┘
   Volunteers don't sign in — open /pickup on a paired iPad.
                       Server status
```

Workspace with a coordinator signed in, Manage tab selected:
```
┌──────────────────────────────────────────────────────────────────┐
│ [▣] Front Range Food Source       (andrew@… · Administrator) [Sign out]
└──────────────────────────────────────────────────────────────────┘
 [ Car-line check-in ][ Packing station ][■ Manage ■]
 Pickup event [Saturday Dec 6 ▾]

 ┌ This week's pickup ─────────────┐ ┌ iPads & phones ─────────────┐
 │ ① Connections        [Check again]│ │ Device name [Car-line iPad 2]│
 │   ● Ready  Google workbook      │ │ [Create pairing PIN]         │
 │   ● Ready  PrintNode            │ │ ┌ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┐ │
 │ ② Pickup event                  │ │   482 913   expires 9:41     │
 │   Tab [12/6 ▾] Name [_______]   │ │  Open …/pickup, enter PIN    │
 │   [Enable] [Preview import]     │ │ └ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ┘ │
 │ ③ Households                    │ │ Car-line iPad 1  used today [Remove]
 │   [Refresh source data]         │ └──────────────────────────────┘
 └─────────────────────────────────┘
 ┌ Coordinators ───────────────────┐ ┌ Attendance in Google Sheets ┐
 │ Email [____________] [Add]      │ │ [Sync now] [Turn on auto]    │
 │ andrew@…   Administrator        │ │ Last export 4:02 PM          │
 │ sam@…      Coordinator [Remove] │ └──────────────────────────────┘
 └─────────────────────────────────┘
```
On phones (≤600 px), the cards stack into a single column and the tabs keep their compact phone sizing.
