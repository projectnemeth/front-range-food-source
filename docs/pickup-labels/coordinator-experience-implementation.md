# Pickup coordinator experience — implementation plan and self-review

Implements [the specification](coordinator-experience-spec.md). Build stamp: `hosted-2026-12-02.1`.

## 1. Change list

### Server
| File | Change |
|------|--------|
| `src/lib/pickup/auth.ts` | Add `email` to `Actor`. `coordinator()` copies `email` from the verified session cookie, so no extra Auth lookup is needed. |
| `src/lib/pickup/coordinators.ts` (new) | `listCoordinators()`, `grantCoordinator(email, who, origin)`, `revokeCoordinator(uid, who)` and `requireOwner(who)`. Grant creates a missing account, then sends Firebase's set-password email through Identity Toolkit `accounts:sendOobCode`. It routes through `FIREBASE_AUTH_EMULATOR_HOST` when that is set. If sending fails, it falls back to an Admin-SDK `generatePasswordResetLink` that the administrator can copy. |
| `src/lib/pickup/api.ts` | Register `listCoordinators`, `grantCoordinator` and `revokeCoordinator` as coordinator methods that also require an owner. `getStation` returns `owner` and `email`. `listDeviceAccess` returns `lastSeenAt`, sorted with active devices first, newest first. |
| `src/app/api/pickup/session/route.ts` | Remove the `grant` and `revoke` actions. `GET` returns `{owner, email}`. |
| `src/lib/pickup/model.ts` | Set `BUILD = "hosted-2026-12-02.1"`. |

### Sign-in door
| File | Change |
|------|--------|
| `src/components/AppChrome.tsx` (new) | Client wrapper. `/pickup/*` routes render bare; every other route keeps the existing `main.container` and language switcher. |
| `src/app/layout.tsx` | Use `AppChrome` instead of the inline `<main>`. |
| `src/app/pickup/manage/page.tsx` | Rewrite as the sign-in door (§3.2). It checks the session on load, forwards when signed in, redirects after sign-in, and handles `?signedOut=1`. It also has a loop guard: no automatic forward if one happened within the last 15 s, tracked in `sessionStorage`. |
| `src/app/pickup/manage/manage.module.css` (new) | Styles for the door (§4 tokens). |

### Workspace (`src/lib/pickup/staff-ui.html`)
- Header: an inline SVG brand mark, plus an `#identity` area holding the existing `#station` pill and a new `#signOut` button.
- Tabs: add `#manageView` to `nav.views`. It's hidden unless `settings.admin`.
- Replace the `<details id="adminTools">` block in the list panel with a `<section id="managePanel">` sibling of `#checkinPanel` and `#packingPanel`, holding four `.card`s. These existing IDs are kept so the tested handlers still work: `sync`, `setup`, `setupResult`, `attendanceNow`, `attendanceAuto`, `attendanceInfo`, `newDeviceLabel`, `createDeviceCode`, `enrollmentCode`, `deviceList`. Added: `coordinatorCard`, `coordinatorEmail`, `addCoordinator`, `coordinatorInfo`, `coordinatorList`, `sessionExpired`.
- `switchView("manage")` hides the check-in and packing panels, the line toggle and the toolbar search and buttons, and shows `#managePanel`. On the first open it calls `loadSetup`, `loadDevices` and, for owners, `loadCoordinators`.
- `renderSetup` is restyled into step 1 (chips) and step 2 (source tab). Step 3 holds the `#sync` button and `#syncTime`.
- The PIN display has a countdown timer. The interval is cleared when a new PIN is made or it expires.
- `loadDevices` renders last used and paired dates, shows removed devices greyed out, and labels its button **Remove**.
- `api()` errors whose message starts with "Coordinator sign-in required" or "Coordinator session expired" show `#sessionExpired`.
- Sign out does a `POST /api/pickup/session {action:"logout"}`, then `location.assign(paired ? "/pickup" : "/pickup/manage?signedOut=1")`.
- `loadApplication()` sets the identity pill, shows the Manage tab and Sign out for admins, and when `coordinatorMode` is set, opens Manage.
- CSS: add the §4 tokens, `.card`, `.cards` grid, `.step`, `.chip`, `.pin`, `.brand` and header identity styles. On phones (≤600 px), the cards stack into one column and the three tabs use the existing compact sizing.

### Tests
- `tests/pickup-fake-server.mjs`: add `owner` and `email` to `getStation`, plus fake `listCoordinators`, `grantCoordinator` and `revokeCoordinator`.
- `tests/pickup-ui.test.mjs`:
  - Change the "adminTools hidden" assertion to check `manageView` and `signOut` instead.
  - New test: Manage loads the checklist, devices and coordinators, and adding a coordinator updates the list.
  - New test: a non-owner coordinator sees the administrators-only note.
  - New test: a PIN shows its pairing instructions.
- `tests/pickup-store.test.ts` (emulator):
  - New test: grant to an existing account, grant to a new email (creates the account), list, revoke, plus a non-owner getting 403.
  - New test: session `GET` returns the email.
- `tests/browser/pickup.spec.ts`: a successful sign-in navigates to `/pickup?coordinator=1`.

### Docs
- `docs/pickup-labels/hosted-deployment.md`: update the "Staff and coordinator addresses" section and steps 7–8.

## 2. Order of work
1. Server: auth email, the coordinators module, API registration, session route trim.
2. Sign-in door: AppChrome, page, CSS.
3. Workspace HTML, CSS and JS.
4. Fake server and tests.
5. Docs, then `npm test`, `typecheck`, `lint`, `build:test`, and the emulator and browser suites where the local toolchain allows.

## 3. Self-review of the spec and this plan

I reviewed the spec and plan as if they were someone else's pull request before building. These are the findings and what was changed as a result.

| # | Finding | Severity | Resolution |
|---|---------|----------|------------|
| R1 | **Redirect loop risk.** `/pickup/manage` forwards on a 200 from `GET /session`, and `/pickup?coordinator=1` redirects back if *its* check fails. Both use `coordinator()`, but a revocation landing between the two requests, or a stale cookie read, could bounce forever. | High | Added a `sessionStorage` loop guard: no auto-forward within 15 s of the previous one. The page shows the form with "Sign in again to continue." |
| R2 | **Set-password email can fail silently.** The browser Firebase API key may have HTTP-referrer restrictions, which reject server-side `sendOobCode` calls. | High | Fall back to an Admin-SDK `generatePasswordResetLink` and show it to the administrator with a "Copy link" button and instructions to send it. The grant itself never depends on email delivery. |
| R3 | **Showing a reset link to an administrator** lets them set another person's password. | Medium | Accepted. Only owners (application ADMIN) can add coordinators, and they already control all pickup data. The link is only returned for **newly created** accounts, never for existing ones, so an admin can't take over an existing user's account through this. |
| R4 | **Creating Firebase accounts was an explicit non-goal** in the previous release notes. | Medium | It's the only workable answer to "where does another user get added". The scope is narrow: owner-only, no password set by the admin, no food-ordering profile created. Documented in the deployment guide. |
| R5 | `getUsers` accepts at most 100 identifiers. | Low | Batch in chunks of 100. |
| R6 | Grants for deleted Auth accounts would break rendering. | Low | Show "(account deleted)" in place of the email, and still offer Remove. |
| R7 | **Revoking an administrator's grant** does nothing, because the ADMIN role still applies, so it would mislead. | Low | The server rejects revoking an ADMIN user (409), and the UI shows no button for them. |
| R8 | **On phones**, three tabs at 15 px could wrap. | Low | Phone CSS uses `grid-auto-flow: column` with equal columns and shortens the labels with `aria-label`-preserving spans ("Check-in", "Packing", "Manage"). |
| R9 | **The UI test harness** only supports a small DOM surface (`append`, `replaceChildren`, `textContent`, `hidden`, `className`, `setAttribute`, `classList`). | Process | New UI code uses only those APIs. The countdown timer uses `setInterval`/`clearInterval`, which the harness provides, and the PIN text is set before the first tick. |
| R10 | **Shared-iPad risk.** A coordinator who signs in on a church iPad stays signed in for 5 days. | Medium | The identity pill and Sign out are now always visible in the header, which addresses P8. The five-day lifetime is unchanged, to avoid scope creep. |
| R11 | **Auto-forwarding** from `/pickup/manage` means a signed-in user can't reach the form to switch accounts. | Low | Switch accounts by signing out (header), which lands on `?signedOut=1` and doesn't forward. |
| R12 | **The `AppChrome` change affects every route.** | Medium | Non-pickup routes render the identical markup. `ApplicationAuth` already used the same pathname test, so the logic matches an existing, tested rule. |
| R13 | **Emulator test for account creation** must not send real email. | Process | `sendOobCode` routes to the Auth emulator when `FIREBASE_AUTH_EMULATOR_HOST` is set, and the emulator accepts it without sending mail. |
| R14 | **CSP on `/pickup`** forbids external images and scripts. | Process | The brand mark is inline SVG. No new network origins. |
| R15 | **Lowercase email normalization** could miss mixed-case accounts. | Low | Firebase Auth already stores emails lowercase, and `getUserByEmail` is case-insensitive. Normalizing keeps the displayed and stored values consistent. |

### Found while verifying the build
| # | Finding | Resolution |
|---|---------|------------|
| R16 | A signed-in coordinator who opened plain `/pickup` on an unpaired laptop was shown "Set up this church iPad", with no way forward. | `getBootstrap` now reports a valid coordinator session (`coordinator: true`), so the pairing gate is skipped. The pairing gate also links to "Sign in to manage pickup". |
| R17 | Screenshots at iPad-landscape width (1180 px) showed three cramped columns: the device-name field was clipped and buttons wrapped to three lines. | Changed to two columns: the step-by-step card on the left, and devices, coordinators and attendance stacked on the right. One column below 900 px. On phones, "Sign out" no longer wraps. |

### Accepted limitations
- Removing a coordinator doesn't delete their Firebase account, so it doesn't affect food ordering. Their next pickup request is refused right away because the grant is checked on every call.
- There's no audit history screen. `grantedBy`, `grantedAt`, `revokedBy` and `revokedAt` are stored for a later audit view.
- The set-password email uses Firebase's default template and action handler. Customizing it happens in the Firebase console (Authentication → Templates).
