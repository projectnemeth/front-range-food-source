"use client";
import { useCallback, useEffect, useState } from "react";
import { parseCsv } from "@/lib/packing/csv";
import { reviewPickupTimestamp } from "@/lib/fulfillment/pickup-window";
import { isPracticeId } from "@/lib/practice";
import styles from "./manage.module.css";

type Summary = {
  pickupDate: string;
  practice?: boolean;
  day: {
    importedAt: string;
    importedBy: string;
    choicesVerified: boolean;
  } | null;
  families: number;
  packed: number;
  boxes: number;
  totals: { heading: string; items: { name: string; families: number }[] }[];
  orders: {
    code: string;
    name: string;
    foodBankId: string;
    counts: { dry: number; fresh: number; frozen: number };
    issues: string[];
    started: { by: string; at: string } | null;
    packed: {
      by: string;
      at: string;
      boxes: number;
      unticked: string[];
      method: "tablet" | "paper";
      recordedBy: string | null;
    } | null;
    changedAfterPacking: boolean;
    missingFromLatestImport: boolean;
    /** From the check-in app's No Show list. */
    noShow?: "flagged" | "possible" | null;
  }[];
};

const ISSUES: Record<string, string> = {
  missingName: "No name on the form",
  conflictingNames: "Two different names on the form",
  conflictingHouseholdSizes: "Two different household sizes",
  unrecognizedChoices: "Has items the app didn’t recognize: check the sheet",
  noItemRequests: "Nothing requested",
  boundaryClockReview:
    "Ordered on the first or last day of the window: check the time",
  repeatedFoodBankId: "Same Food Bank ID as another order",
  repeatedName: "Same name as another order",
};

/** The next first- or third-Saturday distribution, today included. */
function nextDistribution() {
  const d = new Date();
  for (let i = 0; i < 40; i++, d.setDate(d.getDate() + 1)) {
    const day = d.getDate();
    if (d.getDay() === 6 && (day <= 7 || (day >= 15 && day <= 21)))
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  return "";
}
const time = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

async function api(input: RequestInfo, init?: RequestInit) {
  const response = await fetch(input, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(data.error || "Request failed."), {
      status: response.status,
    });
  return data;
}

export default function PackingManage() {
  const [date, setDate] = useState(nextDistribution);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const [signIn, setSignIn] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  // The family being marked packed on paper from this page, and its form.
  const [marking, setMarking] = useState<{
    code: string;
    boxes: number;
    packer: string;
  } | null>(null);

  const refresh = useCallback(async () => {
    if (!date) return;
    try {
      setSummary(await api(`/api/packing?view=summary&date=${date}`));
      setError("");
    } catch (e) {
      if ((e as { status?: number }).status === 401) setSignIn(true);
      else setError((e as Error).message);
    }
  }, [date]);

  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), 20000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  async function upload(file: File) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const rows = parseCsv(await file.text());
      const [header = [], ...data] = rows;
      if (header.slice(39).some((h) => h.trim()))
        throw new Error(
          "This file has more columns than the order form. Download the form responses tab as CSV.",
        );
      // Only this distribution's responses leave the computer, and never the
      // address, county, email, phone, language or ethnicity columns.
      const selected = data
        .map((cells, i) => ({ rowNumber: i + 2, cells: cells.slice(0, 39) }))
        // A practice pickup takes only the practice families' rows; a real one never does.
        .filter((r) =>
          summary?.practice && summary.pickupDate === date
            ? isPracticeId(r.cells[1])
            : !isPracticeId(r.cells[1]) &&
              reviewPickupTimestamp(r.cells[0] ?? "").pickupDate === date,
        )
        .map((r) => ({
          ...r,
          cells: r.cells.map((v, i) => (i >= 3 && i <= 8 ? "" : v)),
        }));
      if (!selected.length)
        throw new Error(
          `No orders in this file are for ${date}. Check the date and that you downloaded the form responses tab.`,
        );
      const result = await api("/api/packing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import",
          pickupDate: date,
          headers: header.slice(0, 39),
          rows: selected,
        }),
      });
      setMessage(
        `Imported ${result.families} ${result.families === 1 ? "family" : "families"}: ${result.added} new, ${result.updated} changed, ${result.unchanged} unchanged` +
          (result.missing ? `, ${result.missing} no longer in the file` : "") +
          (result.changedAfterPacking
            ? `. ${result.changedAfterPacking} changed after packing: see the list.`
            : "."),
      );
      await refresh();
    } catch (e) {
      if ((e as { status?: number }).status === 401) setSignIn(true);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function markPaper() {
    if (!marking) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/packing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "paper",
          code: marking.code,
          packer: marking.packer,
          boxes: marking.boxes,
          unticked: [],
        }),
      });
      setMarking(null);
      await refresh();
    } catch (e) {
      if ((e as { status?: number }).status === 401) setSignIn(true);
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (signIn)
    return (
      <div className={styles.screen}>
        <main className={styles.main}>
          <h1>Saturday sheets &amp; packing</h1>
          <p>
            Sign in as a pickup coordinator first:{" "}
            <a href="/pickup/manage">open pickup Manage</a>, then come back to
            this page.
          </p>
        </main>
      </div>
    );

  const current =
    summary?.orders.filter((o) => !o.missingFromLatestImport) ?? [];
  const attention =
    summary?.orders.filter(
      (o) =>
        o.issues.length ||
        o.noShow ||
        o.changedAfterPacking ||
        o.missingFromLatestImport ||
        (o.packed?.unticked.length ?? 0) > 0,
    ) ?? [];

  return (
    <div className={styles.screen}>
      <main className={styles.main}>
        <h1>Saturday sheets &amp; packing</h1>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        {message && <p className={styles.ok}>{message}</p>}

        <section className={styles.card} data-tour="packing-import">
          <label className={styles.row}>
            Distribution{" "}
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <h2>1. Import the orders</h2>
          <p>
            In the responses spreadsheet, open the tab with the form responses
            (currently <b>2025</b>) and choose File → Download → Comma-separated
            values (.csv). Then choose that file here. Importing again later is
            safe: packed orders are kept, and changes are flagged.
          </p>
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy || !date}
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          {summary?.practice && summary.pickupDate === date && (
            <p className={styles.practice}>
              PRACTICE pickup: fictional families only. Import the practice form
              responses file; real responses are ignored for this date.
            </p>
          )}
          {summary?.day && (
            <p className={styles.muted}>
              Last import {time(summary.day.importedAt)} by{" "}
              {summary.day.importedBy}.
            </p>
          )}
        </section>

        {summary && summary.families > 0 && (
          <>
            <section className={styles.card} data-tour="packing-print">
              <h2>2. Print the sheets</h2>
              <p>
                One print job, two pages per family, alphabetical by first name.
                Print on the main office printer.
              </p>
              <div className={styles.buttons}>
                <a
                  className={styles.button}
                  href={`/packing/print?date=${date}&layout=A`}
                  target="_blank"
                  rel="noopener"
                >
                  A: dry goods packed on the iPad
                </a>
                <a
                  className={styles.button}
                  href={`/packing/print?date=${date}&layout=B`}
                  target="_blank"
                  rel="noopener"
                >
                  B: dry goods packed on paper or the iPad
                </a>
              </div>
              <p className={styles.muted}>
                B adds the dry goods as a tick-box list, for volunteers who
                prefer a pen. Every sheet still has its QR code, so iPad packers
                can use the same sheets. Boxes packed on paper go on the done
                table, where someone with an iPad records them (on the iPad: Dry
                packing → Record paper sheets), or use “Mark packed on paper”
                below.
              </p>
            </section>

            <section className={styles.card} data-tour="packing-progress">
              <h2>3. Packing progress</h2>
              <p className={styles.big}>
                <b>{summary.packed}</b> of <b>{summary.families}</b> families
                packed · {summary.boxes} boxes
              </p>
              {attention.length > 0 && (
                <>
                  <h3>Needs a look ({attention.length})</h3>
                  <ul className={styles.list}>
                    {attention.map((o) => (
                      <li key={o.code}>
                        <b>{o.name || "(no name)"}</b>{" "}
                        <span className={styles.muted}>{o.code}</span>
                        <ul>
                          {o.noShow === "flagged" && (
                            <li>
                              <b>NO SHOW:</b> gets a pre-packed box, not this
                              order. The sheet says so.
                            </li>
                          )}
                          {o.noShow === "possible" && (
                            <li>
                              Possible No Show: confirm or set aside in pickup
                              Manage → No Show list
                            </li>
                          )}
                          {o.missingFromLatestImport && (
                            <li>
                              No longer in the latest import: don’t pack unless
                              you know why
                            </li>
                          )}
                          {o.changedAfterPacking && (
                            <li>
                              Changed after packing: re-check the box, then pack
                              it again on the tablet
                            </li>
                          )}
                          {o.issues.map((i) => (
                            <li key={i}>{ISSUES[i] ?? i}</li>
                          ))}
                          {o.packed && o.packed.unticked.length > 0 && (
                            <li>
                              {o.packed.method === "paper"
                                ? "Left unticked on the paper sheet"
                                : "Finished with unticked items"}
                              : {o.packed.unticked.join(", ")}
                            </li>
                          )}
                        </ul>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Family</th>
                    <th>Code</th>
                    <th>Dry</th>
                    <th>Fresh</th>
                    <th>Meat</th>
                    <th>Packed</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {current.map((o) => (
                    <tr key={o.code}>
                      <td>{o.name || "(no name)"}</td>
                      <td>{o.code}</td>
                      <td>{o.counts.dry}</td>
                      <td>{o.counts.fresh}</td>
                      <td>{o.counts.frozen}</td>
                      <td>
                        {o.packed
                          ? `${o.packed.by}, ${o.packed.boxes} ${o.packed.boxes === 1 ? "box" : "boxes"}${o.packed.method === "paper" ? " · on paper" : ""}`
                          : o.started
                            ? `Opened by ${o.started.by}`
                            : "Not yet"}
                      </td>
                      <td>
                        {marking?.code === o.code ? (
                          <form
                            className={styles.mark}
                            onSubmit={(e) => {
                              e.preventDefault();
                              void markPaper();
                            }}
                          >
                            <label>
                              Boxes{" "}
                              <input
                                type="number"
                                min={1}
                                max={20}
                                required
                                value={marking.boxes}
                                onChange={(e) =>
                                  setMarking({
                                    ...marking,
                                    boxes: Math.min(
                                      20,
                                      Math.max(1, Number(e.target.value) || 1),
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label>
                              Packed by{" "}
                              <input
                                maxLength={60}
                                placeholder="Name on the sheet"
                                value={marking.packer}
                                onChange={(e) =>
                                  setMarking({
                                    ...marking,
                                    packer: e.target.value,
                                  })
                                }
                              />
                            </label>
                            <button type="submit" disabled={busy}>
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setMarking(null)}
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          !o.packed && (
                            <button
                              type="button"
                              className={styles.small}
                              onClick={() =>
                                setMarking({
                                  code: o.code,
                                  boxes: 1,
                                  packer: "",
                                })
                              }
                            >
                              Mark packed on paper
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            <section className={styles.card}>
              <h2>Request totals</h2>
              <p className={styles.muted}>
                How many families asked for each item. Items the app didn’t
                recognize aren’t counted.
              </p>
              <div className={styles.totals}>
                {summary.totals.map((section) => (
                  <div key={section.heading}>
                    <h3>{section.heading}</h3>
                    <table className={styles.table}>
                      <tbody>
                        {section.items.map((i) => (
                          <tr key={i.name}>
                            <td>{i.name}</td>
                            <td className={styles.num}>{i.families}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
        {summary && summary.families === 0 && (
          <p className={styles.muted}>No orders imported for this date yet.</p>
        )}
      </main>
    </div>
  );
}
