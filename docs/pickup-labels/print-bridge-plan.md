# Replacing PrintNode with our own print bridge

Status: live since 2026-12-08. Production runs with `PICKUP_PRINT_PROVIDER=bridge` (release `hosted-2026-12-08.1`), and the bridge runs on the packing Mac as the launchd agent `org.frfs.print-bridge` (log: `~/Library/Logs/frfs-print-bridge.log`). `/api/pickup/health` reports the active print service. PrintNode remains available as a fallback setting.

## Turning it on

1. On the packing Mac, run `tools/print-bridge/install.sh`. It finds the Zebra's address from the Mac's printer list, creates a secret if you don't give one, checks the printer, and starts the bridge at login. Log: `~/Library/Logs/frfs-print-bridge.log`. To remove it: `tools/print-bridge/uninstall.sh`.
2. In Vercel (Production), set `PICKUP_BRIDGE_SECRET` to the secret the installer printed, and redeploy. The bridge starts checking in, which you can see in Manage → Connections only after step 3. Until then, labels still go through PrintNode.
3. Set `PICKUP_PRINT_PROVIDER=bridge` and redeploy. New labels go to the bridge. `PICKUP_PRINTER_CONFIG` keeps its DPI and size, and its `id` is ignored. To go back, remove the variable and redeploy; labels already queued for the bridge stay with it.

## Running it on a Windows PC

Added 2026-12-17. The same `bridge.mjs` runs on Windows with the official, signed `node.exe` shipped beside it, so the PC needs nothing else installed. An earlier draft packed everything into one unsigned exe (a Node single executable). A review found that Windows 11 Smart App Control can block unsigned programs outright, and antivirus software often flags them, so the package ships Node's own signed binary unchanged.

1. On the Mac, run `tools/print-bridge/windows/build.sh`. It downloads the Windows Node.js of the same version as the Mac's Node, checks it against nodejs.org's SHA-256 list (cached in `tools/print-bridge/.cache/`), and writes `tools/print-bridge/dist/FRFS-Print-Bridge-Windows.zip`. Both folders are gitignored.
2. Copy the zip to the PC, unzip it and double-click `Setup.cmd` (it asks for administrator permission). It asks for the app address, the printer IP and the secret, the same `PICKUP_BRIDGE_SECRET` as in Vercel. `bridge.mjs --check` then tests the settings (exit 1), the printer (exit 2), and that the app accepts the secret (exit 3). Setup registers the scheduled task `FRFS Print Bridge`. It runs `node.exe --use-system-ca bridge.mjs` as SYSTEM at startup, so no one needs to sign in, with a 5-minute repeat that restarts it if it stopped. `--use-system-ca` makes Node trust the Windows certificate store, for antivirus that inspects HTTPS.
3. Keeping the PC awake: while the app reports a pickup event open (claims not answered `idle`), the bridge runs `keep-awake.ps1`, which holds `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED)`. The display flag is there because Modern Standby PCs can enter standby when the screen turns off. If the script stops during a pickup, it is restarted at most every 5 minutes. On other days the PC sleeps normally, and the screen turns off as usual. On the PC, `powercfg /requests` shows the request while it is held.
4. Files are in `C:\ProgramData\frfs-print-bridge\`, which only SYSTEM and Administrators can open because it holds the secret. The log is `logs\bridge.log`, readable by all users through its full path. To update, run a newer package's `Setup.cmd`; settings are kept, and `Setup.cmd -Reconfigure` asks again. Setup asks its questions before it touches a running install. It then disables the task while it replaces files, so an old copy can't restart with old settings, and it re-enables the old task if setup fails or is cancelled with Ctrl+C. Setup takes ownership of the folder for Administrators before locking it down. To remove it: `Uninstall.cmd`.

Run only one bridge at a time. Two bridges never print the same label, but they compete for the printer's single connection and overwrite each other's status in Manage → Connections. When moving to the PC, run `tools/print-bridge/uninstall.sh` on the Mac after the PC's test labels print.

## What was built

- `src/lib/pickup/bridge.ts`: claim (answers at once, one label handed out once), result, heartbeat, and the setup-check wording.
- `src/app/api/pickup/bridge/route.ts`: `POST /api/pickup/bridge`, with `Authorization: Bearer <PICKUP_BRIDGE_SECRET>`.
- `store.ts` and `model.ts`: the `PICKUP_PRINT_PROVIDER` switch. Bridge jobs use PrintNode's state names (`new`, `sent_to_client`, `done`, `error`, `expired`, `unknown`), so the iPad screens work unchanged. An uncollected label expires after 120 s. A collected label with no answer after 45 s becomes "Outcome unknown", and a late answer still counts.
- `tools/print-bridge/`: `bridge.mjs` (no dependencies), `install.sh` and `uninstall.sh`. Before every label the bridge asks the printer for `~HS` status, and it won't send to a printer that is out of labels, open or paused.
- Tests: `tests/print-bridge.test.mjs` (fake Zebra on localhost) and eight bridge tests in `tests/pickup-store.test.ts` (emulator).

Written 2026-12-07.

## What PrintNode does for us today

The app uses a small part of PrintNode. It doesn't need the rest.

1. The iPad checks a household in. The server saves a `Prepared` job with ZPL in Firestore (`src/lib/pickup/store.ts`).
2. `dispatch()` POSTs the ZPL to `api.printnode.com/printjobs` with an idempotency key and a 120-second expiry.
3. The PrintNode app on the always-awake Mac receives the job and sends it to the Zebra ZD421.
4. `checkPrintStatus()` and `printerHealth()` ask PrintNode whether the job ran and whether the Mac and printer are online.

The printer is on the network: the Mac's CUPS queue `Food_Packing_Zebra` points to `socket://10.101.4.240:9100`, which is raw ZPL over TCP. So the Mac only relays jobs, because Vercel can't reach a printer on the local network.

## Why the iPad can't print to the Zebra directly

| Route | Problem |
|---|---|
| Safari → `http://printer:9100` or the printer's web server | The app page is HTTPS, so Safari blocks mixed content. Safari also can't open raw TCP sockets. |
| Zebra Browser Print | Not available on iOS. |
| Web Bluetooth | Not supported in Safari. |
| AirPrint from Safari | Every label needs a tap in the print dialog. It prints a rendered page, not our ZPL, so the label layout tests no longer apply. Whether the ZD421 firmware supports AirPrint is also unconfirmed. |
| Native iOS app with the Zebra Link-OS SDK | Works, but means an App Store or TestFlight app to maintain on every iPad. Too much for one printer. |

Something on the local network has to hold the job and pass it to the printer. The Mac already does this, so it's the bridge.

## Recommendation: a small "print bridge" on the Mac that pulls jobs

A single Node script with no dependencies (about 200 lines) runs on the Mac under `launchd`. It makes only outbound HTTPS calls to our own app, so there's no port forwarding or inbound firewall rule. It sends ZPL straight to `10.101.4.240:9100`.

```
iPad ──HTTPS──▶ Vercel app ──Firestore job "Queued"──┐
                                                    │
Mac print bridge ──HTTPS, every 3 s or 20 s──────────┘
      │  claim job → TCP 9100 → ZD421
      └─ report Printed / Failed, heartbeat + printer status
```

### Server changes (Next.js app)

1. **Provider switch.** Add `PICKUP_PRINT_PROVIDER=printnode|bridge` (default `printnode`), so both can run while we switch over and PrintNode can be switched back on in one step.
2. **`dispatch()` for the bridge.** It keeps the existing transaction (expiry, source-changed checks). It moves the job to `Queued` instead of calling PrintNode, with `providerId` set to the job ID.
3. **New routes under `/api/pickup/bridge/`**, authenticated with `PICKUP_BRIDGE_SECRET` (server-only, compared in constant time, separate from `CRON_SECRET`):
   - `POST claim`: answers at once (the bridge sends `waitMs: 0` and asks again after the `pollMs` in the answer: 3 s on a pickup day and the day before, 20 s on other days while an event is open). It looks in Firestore for the oldest `Queued` job. Bridges before `print-bridge-2026-12-19.1` sent `waitMs: 20000`, a long poll the route still honours for them, and Check setup flags them as out of date. It claims the job in a transaction (`Sending to printer` with a 30 s lease) and returns `{id, zpl}`. A job past its 120 s expiry is marked `Failed` with the existing "expired" message, never printed.
   - `POST result`: `{id, outcome: "printed" | "failed", reason}`. Printed becomes `Submitted` with `providerState: "done"`, and failed becomes `Failed` with a staff-facing reason.
   - `POST heartbeat`: every 30 s. It reports the bridge version and the printer status from step 4 below.
4. **No automatic retry.** This keeps the current rule. If the lease runs out after a claim, for example because the Mac crashed mid-send, the job becomes `Outcome unknown` and staff reprint on purpose. A label can't print twice without someone asking.
5. **`printerHealth()` for the bridge** reads the last heartbeat. Examples: "Packing Mac last checked in 12 s ago; printer ready". "Packing Mac hasn't checked in for 3 minutes. Make sure it's awake and the print bridge is running." "Printer is out of labels." The Connections checklist and setup check need no layout changes. Only the wording "PrintNode" changes to "Label printer".
6. **`checkPrintStatus()`** returns the stored state for bridge jobs and makes no outside call.

### The bridge (`tools/print-bridge/`)

1. `bridge.mjs` loops: claim → send ZPL over TCP 9100 → wait for the socket to close cleanly → report the result. On a connection error it reports `failed` with "Couldn't reach the label printer at 10.101.4.240. Check it's on and connected to the network."
2. **Printer status**, which PrintNode never gave us. Before each job and on each heartbeat, the bridge sends ZPL `~HS` on port 9100 and parses the reply: paper out, head open, paused, ribbon out. A job doesn't go to a printer that's out of labels. It's reported as failed with a reason a volunteer can act on.
3. `install.sh` writes the secret and app URL to a `0600` config file in `~/Library/Application Support/frfs-print-bridge/`. It installs a `launchd` agent with `RunAtLoad` and `KeepAlive`, so the bridge restarts after crashes and reboots, and adds a log file.
4. The Mac must stay awake, as it must for PrintNode today: Energy settings "Prevent automatic sleeping", or `caffeinate` in the launchd job.
5. Optional later step: the same script runs on a ~$50 Raspberry Pi next to the printer, so the bridge no longer needs a Mac.

### Cost

- PrintNode: $9/month, which is $108/year.
- Bridge: $0 extra on the current Vercel and Firebase plans, as long as the bridge never long-polls. The first version did, on the assumption that Vercel bills only active CPU. It does not: Fluid compute also bills Provisioned Memory (function memory × the time a request is open, waiting included). A 20 s long poll repeated back to back kept a 2 GB function busy for as long as an event was open, about 48 GB-hours a day against the Hobby allowance of 360 a month, and Vercel pauses the project past that. Since 2026-12-19 the bridge asks every 3 s and each ask returns at once: roughly 0.3 GB-hours per hour an event is open. Asking every 3 s around the clock then used about 7.5 minutes of Active CPU a day, close to the 4 hours a month Hobby allows, so since `print-bridge-2026-12-23.1` the app sets the pace: 3 s around a pickup date and 20 s on other days. Close pickup events when the day is done. The Firestore checks add about 2,400 reads per hour while an event is open. To stay well inside the free tier, the bridge polls only while a pickup event is enabled and slows to one check a minute otherwise.
- The real cost is upkeep. We own the reliability that PrintNode handled, including a Mac that sleeps, a printer IP that changes, and macOS updates. The heartbeat warnings above exist to make those failures obvious.

### Printer IP

Give the ZD421 a DHCP reservation, or a static IP on the printer, so `10.101.4.240` doesn't change. Put the address in the bridge config, not in code.

## Work plan

| Step | Work | Proof |
|---|---|---|
| 1 ✅ | Provider switch plus bridge dispatch, claim, result and heartbeat routes | Unit tests. Emulator tests for claim races, lease expiry, the 120 s expiry and no double print |
| 2 ✅ | Bridge script with a fake TCP printer that records the bytes it receives and answers `~HS` | Node tests against a fake printer on localhost |
| 3 ✅ | Health check and wording on the Connections checklist and in the setup check | Browser test with mocked heartbeat states |
| 4 | `install.sh` plus launchd, installed on the packing Mac | Reboot the Mac and confirm the bridge restarts and a heartbeat appears |
| 5 | Test print of one fictional household with `PICKUP_PRINT_PROVIDER=bridge`, then out-of-labels and printer-unplugged tests | A physical label, and a clear on-screen reason for each failure |
| 6 | Run one real pickup on the bridge with PrintNode still installed as a fallback | Staff confirm labels printed |
| 7 | Cancel PrintNode after two clean pickups | Remove `PRINTNODE_API_KEY` |

Estimate: steps 1–3 take one to two working sessions. Steps 4–6 need someone at the Mac and printer.

## Open questions

- Is the packing Mac always this Mac, and is the printer always at the church network address? If the printer goes to other sites, the bridge machine goes with it.
- Should PrintNode stay as a paid fallback for a month during the switch? This plan assumes yes.
