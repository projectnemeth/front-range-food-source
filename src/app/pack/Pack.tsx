"use client";
import { useEffect, useMemo, useState } from "react";
import styles from "./pack.module.css";

// Thursday/Friday dry packing on a paired iPad. The packer scans the QR code on the
// family's sheet (the iPad camera opens /pack?c=CODE), ticks each dry item into the
// box, enters the box count and taps Done, then tapes the sheet to the first box.
// In "record paper sheets" mode the iPad instead records boxes a volunteer packed
// from the paper sheet: scan the sheet taped to the finished box, check the box
// count written on it, and save. The mode stays on for every scan until switched off.

type Item = { key: string; name: string; unrecognized: boolean };
type Order = {
  code: string;
  pickupDate: string;
  name: string;
  foodBankId: string;
  household: {
    total: number | null;
    adults: number | null;
    seniors: number | null;
    kids: number | null;
    infants: number | null;
  };
  glutenFree: number | true | null;
  vegan: number | true | null;
  babyDetails: string[];
  note: string;
  dry: { heading: string; items: Item[] }[];
  saturday: { fresh: number; frozen: number };
  started: { by: string; at: string } | null;
  packed: { by: string; at: string; boxes: number; unticked: string[] } | null;
  changedAfterPacking: boolean;
  missingFromLatestImport: boolean;
  /** On the No Show list: they get a pre-packed box, not this order. */
  noShow?: boolean;
};

const NAME_KEY = "frfs_packer_name";
const MODE_KEY = "frfs_pack_mode";
const ticksKey = (code: string) => `frfs_pack_ticks_${code}`;
const CODE_RE = /^[34679ACDEFGHJKMNPQRTUVWXY]{4}$/;

async function api(input: RequestInfo, init?: RequestInit) {
  const response = await fetch(input, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      String(
        data.error ||
          "Something went wrong. Check the connection and try again.",
      ).replace(/^DEVICE_ACCESS_REQUIRED:\s*/, ""),
    );
  return data;
}
const post = (payload: unknown) =>
  api("/api/packing", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

const time = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
const day = (date: string) => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
};
function household(h: Order["household"]) {
  const part = (n: number | null, one: string, many: string) =>
    n ? `${n} ${n === 1 ? one : many}` : null;
  const parts = [
    part(h.adults, "adult", "adults"),
    part(h.kids, "child", "children"),
    part(h.seniors, "senior", "seniors"),
    part(h.infants, "infant", "infants"),
  ].filter(Boolean);
  return `${h.total === null ? "Household size not given" : `Household of ${h.total}`}${parts.length ? ` (${parts.join(", ")})` : ""}`;
}

export default function Pack() {
  const [packer, setPacker] = useState<string | null>(() => {
    try {
      return localStorage.getItem(NAME_KEY);
    } catch {
      return null;
    }
  });
  const [nameDraft, setNameDraft] = useState("");
  const [paperMode, setPaperMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MODE_KEY) === "paper";
    } catch {
      return false;
    }
  });
  const [sheetPacker, setSheetPacker] = useState("");
  const [code, setCode] = useState<string | null>(
    () =>
      new URLSearchParams(window.location.search)
        .get("c")
        ?.trim()
        .toUpperCase() || null,
  );
  const [codeDraft, setCodeDraft] = useState("");
  const [order, setOrder] = useState<
    (Order & { startedRecently: boolean }) | null
  >(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [boxes, setBoxes] = useState(1);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [finished, setFinished] = useState<{
    name: string;
    boxes: number;
    paper?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!code || !packer) return;
    let cancelled = false;
    api(`/api/packing?code=${encodeURIComponent(code)}`)
      .then((o: Order) => {
        if (cancelled) return;
        let saved: string[] = [];
        // Paper mode marks items left unticked; never mix in a packer's saved ticks.
        if (!paperMode)
          try {
            saved = JSON.parse(sessionStorage.getItem(ticksKey(code)) || "[]");
          } catch {}
        setTicked(new Set(saved));
        setBoxes(o.packed?.boxes ?? 1);
        setSheetPacker("");
        setOrder({
          ...o,
          startedRecently:
            !!o.started && Date.now() - Date.parse(o.started.at) < 3 * 3600_000,
        });
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [code, packer, paperMode]);

  // Record who opened the order, so a second packer sees it is already in progress.
  useEffect(() => {
    if (order && packer && !order.packed && !paperMode)
      void post({ action: "start", code: order.code, packer }).catch(() => {});
  }, [order, packer, paperMode]);

  const items = useMemo(
    () => order?.dry.flatMap((s) => s.items) ?? [],
    [order],
  );
  const unticked = items.filter((i) => !ticked.has(i.key));

  function toggle(key: string) {
    setConfirming(false);
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        if (order && !paperMode)
          sessionStorage.setItem(
            ticksKey(order.code),
            JSON.stringify([...next]),
          );
      } catch {}
      return next;
    });
  }

  function openCode(raw: string) {
    // Accept a typed code or a pasted link from the QR code.
    const c = (raw.match(/[?&]c=([A-Za-z0-9]+)/)?.[1] ?? raw)
      .trim()
      .toUpperCase();
    if (!CODE_RE.test(c)) {
      setError("Codes are 4 letters and numbers, printed under the QR code.");
      return;
    }
    setFinished(null);
    setError("");
    setOrder(null);
    window.history.replaceState(null, "", `/pack?c=${c}`);
    setCode(c);
  }

  function nextFamily() {
    window.history.replaceState(null, "", "/pack");
    setCode(null);
    setOrder(null);
    setCodeDraft("");
    setConfirming(false);
    setError("");
  }

  async function finish(force: boolean) {
    if (!order || !packer) return;
    if (unticked.length && !force) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    setError("");
    try {
      await post({
        action: "finish",
        code: order.code,
        packer,
        boxes,
        ticked: [...ticked],
      });
      try {
        sessionStorage.removeItem(ticksKey(order.code));
      } catch {}
      setFinished({ name: order.name, boxes });
      nextFamily();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  function switchMode(paper: boolean) {
    try {
      if (paper) localStorage.setItem(MODE_KEY, "paper");
      else localStorage.removeItem(MODE_KEY);
    } catch {}
    setPaperMode(paper);
    setFinished(null);
    setError("");
  }

  // Paper mode: in `ticked`, a ticked key means "left unticked on the sheet".
  async function recordPaper() {
    if (!order || !packer) return;
    setBusy(true);
    setError("");
    try {
      await post({
        action: "paper",
        code: order.code,
        packer: sheetPacker,
        recordedBy: packer,
        boxes,
        unticked: [...ticked],
      });
      try {
        sessionStorage.removeItem(ticksKey(order.code));
      } catch {}
      setFinished({ name: order.name, boxes, paper: true });
      nextFamily();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function saveName() {
    const name = nameDraft.replace(/\s+/g, " ").trim();
    if (!/\S+ \S+/.test(name) || name.length > 60) {
      setError("Type your first and last name.");
      return;
    }
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {}
    setError("");
    setPacker(name);
  }

  return (
    <div className={styles.screen}>
      <div className={styles.bar}>
        <strong>{paperMode ? "Recording paper sheets" : "Dry packing"}</strong>
        {packer && (
          <span>
            {packer} ·{" "}
            <button
              className={styles.link}
              onClick={() => {
                setNameDraft("");
                setPacker(null);
                try {
                  localStorage.removeItem(NAME_KEY);
                } catch {}
              }}
            >
              Not you?
            </button>
          </span>
        )}
      </div>
      <main className={styles.main}>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}

        {!packer ? (
          <section className={styles.card}>
            <h1>{paperMode ? "Who is recording?" : "Who is packing?"}</h1>
            <p>
              Type your first and last name. It is saved with each family you{" "}
              {paperMode ? "record" : "pack"}.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveName();
              }}
            >
              <input
                className={styles.input}
                autoFocus
                autoComplete="name"
                placeholder="First and last name"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
              />
              <button className={styles.primary} type="submit">
                Continue
              </button>
            </form>
          </section>
        ) : !code ? (
          <section className={styles.card}>
            {finished && (
              <div className={styles.done}>
                <strong>
                  {finished.paper ? "Recorded" : "Packed"}: {finished.name}
                </strong>
                <p>
                  {finished.paper
                    ? `${finished.boxes} ${finished.boxes === 1 ? "box" : "boxes"}, packed on paper.`
                    : `Write the name on ${finished.boxes === 1 ? "the box" : `all ${finished.boxes} boxes`}. Tape the sheet to the first box.`}
                </p>
              </div>
            )}
            {paperMode ? (
              <>
                <h1>
                  {finished ? "Next box" : "Record a box packed on paper"}
                </h1>
                <p>
                  Scan the QR code on the sheet taped to the finished box, or
                  type the code printed under it.
                </p>
              </>
            ) : (
              <>
                <h1>{finished ? "Next family" : "Pick up a sheet"}</h1>
                <p>
                  Scan the QR code on the family’s sheet with the iPad camera,
                  or type the code printed under it.
                </p>
              </>
            )}
            <form
              data-tour="pack-code"
              onSubmit={(e) => {
                e.preventDefault();
                openCode(codeDraft);
              }}
            >
              <input
                className={`${styles.input} ${styles.code}`}
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={60}
                placeholder="Code"
                value={codeDraft}
                onChange={(e) => setCodeDraft(e.target.value)}
              />
              <button className={styles.primary} type="submit">
                Open
              </button>
            </form>
            <p className={styles.modeSwitch} data-tour="pack-mode">
              {paperMode ? (
                <button
                  className={styles.link}
                  onClick={() => switchMode(false)}
                >
                  Back to packing on the iPad
                </button>
              ) : (
                <>
                  Someone packed on paper?{" "}
                  <button
                    className={styles.link}
                    onClick={() => switchMode(true)}
                  >
                    Record paper sheets
                  </button>
                </>
              )}
            </p>
          </section>
        ) : !order && !error ? (
          <p className={styles.muted}>Opening {code}…</p>
        ) : !order ? (
          <button className={styles.secondary} onClick={nextFamily}>
            Back
          </button>
        ) : (
          <>
            <section className={styles.family}>
              {order.noShow && (
                <p className={styles.noShow} role="alert">
                  <b>NO SHOW: don’t pack this order.</b> This family missed a
                  pickup and gets a pre-packed box on Saturday instead. Ask the
                  coordinator if you think that’s wrong.
                </p>
              )}
              <h1>{order.name || "(no name given)"}</h1>
              <p>
                {day(order.pickupDate)}
                {order.foodBankId ? ` · ID ${order.foodBankId}` : ""} · code{" "}
                {order.code}
              </p>
              <p>{household(order.household)}</p>
              <div className={styles.flags}>
                {order.glutenFree !== null && (
                  <span>
                    Gluten free
                    {order.glutenFree === true ? "" : `: ${order.glutenFree}`}
                  </span>
                )}
                {order.vegan !== null && (
                  <span>
                    Vegan{order.vegan === true ? "" : `: ${order.vegan}`}
                  </span>
                )}
              </div>
              {order.note && (
                <p className={styles.note}>
                  <b>Family note:</b> {order.note}
                </p>
              )}
            </section>

            {paperMode && (
              <section className={styles.finish}>
                <h2 className={styles.paperTitle}>Packed on paper</h2>
                <p>
                  Check the sheet: copy the box count and the name the packer
                  wrote.
                </p>
                {order.packed && (
                  <p className={styles.warn}>
                    Already recorded: {order.packed.by}, {order.packed.boxes}{" "}
                    {order.packed.boxes === 1 ? "box" : "boxes"} (
                    {time(order.packed.at)}). Saving again replaces it.
                  </p>
                )}
                {order.missingFromLatestImport && (
                  <p className={styles.warn}>
                    This order is no longer on the latest order list. Tell the
                    coordinator.
                  </p>
                )}
                <div className={styles.boxes}>
                  <span>Boxes</span>
                  <button
                    aria-label="One fewer box"
                    onClick={() => setBoxes((b) => Math.max(1, b - 1))}
                  >
                    −
                  </button>
                  <strong>{boxes}</strong>
                  <button
                    aria-label="One more box"
                    onClick={() => setBoxes((b) => Math.min(20, b + 1))}
                  >
                    +
                  </button>
                </div>
                <label className={styles.field}>
                  Packed by (as written on the sheet)
                  <input
                    className={styles.input}
                    maxLength={60}
                    placeholder="Name or initials, if written"
                    value={sheetPacker}
                    onChange={(e) => setSheetPacker(e.target.value)}
                  />
                </label>
                {items.length > 0 && (
                  <details className={styles.missing}>
                    <summary>
                      Something left unticked on the sheet?{" "}
                      {ticked.size > 0 && <b>({ticked.size} marked)</b>}
                    </summary>
                    <p className={styles.muted}>
                      Tap any item that isn’t ticked on the paper. The
                      coordinator will see it.
                    </p>
                    <ul>
                      {items.map((item) => (
                        <li key={item.key}>
                          <button
                            className={`${styles.item} ${ticked.has(item.key) ? styles.flagged : ""}`}
                            aria-pressed={ticked.has(item.key)}
                            onClick={() => toggle(item.key)}
                          >
                            <span className={styles.box}>
                              {ticked.has(item.key) ? "✕" : ""}
                            </span>
                            <span>{item.name}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <button
                  className={`${styles.primary} ${styles.big}`}
                  disabled={busy}
                  onClick={() => void recordPaper()}
                >
                  Record as packed
                </button>
                <button className={styles.link} onClick={nextFamily}>
                  Cancel, back to scanning
                </button>
              </section>
            )}
            {!paperMode && (
              <>
                {order.packed && (
                  <p className={styles.warn}>
                    Already packed by {order.packed.by} ({time(order.packed.at)}
                    , {order.packed.boxes}{" "}
                    {order.packed.boxes === 1 ? "box" : "boxes"}). Tapping Done
                    again replaces that record.
                  </p>
                )}
                {!order.packed &&
                  order.started &&
                  order.started.by !== packer &&
                  order.startedRecently && (
                    <p className={styles.warn}>
                      {order.started.by} opened this family at{" "}
                      {time(order.started.at)}. Check they aren’t packing it
                      now.
                    </p>
                  )}
                {order.changedAfterPacking && (
                  <p className={styles.warn}>
                    The family changed their order after it was packed. Check
                    the box against this list.
                  </p>
                )}
                {order.missingFromLatestImport && (
                  <p className={styles.warn}>
                    This order is no longer on the latest order list. Ask the
                    coordinator before packing.
                  </p>
                )}

                <div className={styles.progress}>
                  <strong>
                    {items.length - unticked.length} of {items.length} packed
                  </strong>
                  <div className={styles.meter}>
                    <span
                      style={{
                        width: `${items.length ? ((items.length - unticked.length) / items.length) * 100 : 100}%`,
                      }}
                    />
                  </div>
                </div>

                {order.dry.length === 0 && (
                  <p className={styles.card}>
                    No dry goods requested. Use one box for Saturday’s items.
                  </p>
                )}
                {order.dry.map((section) => (
                  <section key={section.heading} className={styles.section}>
                    <h2>{section.heading}</h2>
                    {section.heading === "Row 2: baby" &&
                      order.babyDetails.map((d) => (
                        <p key={d} className={styles.detail}>
                          {d}
                        </p>
                      ))}
                    <ul>
                      {section.items.map((item) => (
                        <li key={item.key}>
                          <button
                            className={`${styles.item} ${ticked.has(item.key) ? styles.ticked : ""}`}
                            aria-pressed={ticked.has(item.key)}
                            onClick={() => toggle(item.key)}
                          >
                            <span className={styles.box}>
                              {ticked.has(item.key) ? "✓" : ""}
                            </span>
                            <span>
                              {item.name}
                              {item.unrecognized && (
                                <small> (written in by the family)</small>
                              )}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}

                <p className={styles.muted}>
                  Saturday, on paper: {order.saturday.fresh} fresh &amp;
                  refrigerated, {order.saturday.frozen} meat &amp; freezer{" "}
                  {order.saturday.frozen === 1 ? "item" : "items"}.
                </p>

                <section className={styles.finish}>
                  <div className={styles.boxes}>
                    <span>Boxes</span>
                    <button
                      aria-label="One fewer box"
                      onClick={() => setBoxes((b) => Math.max(1, b - 1))}
                    >
                      −
                    </button>
                    <strong>{boxes}</strong>
                    <button
                      aria-label="One more box"
                      onClick={() => setBoxes((b) => Math.min(20, b + 1))}
                    >
                      +
                    </button>
                  </div>
                  {confirming ? (
                    <div className={styles.confirm}>
                      <p>
                        <b>
                          {unticked.length}{" "}
                          {unticked.length === 1
                            ? "item isn’t"
                            : "items aren’t"}{" "}
                          ticked:
                        </b>{" "}
                        {unticked.map((i) => i.name).join(", ")}. Finish anyway?
                      </p>
                      <button
                        className={styles.secondary}
                        onClick={() => setConfirming(false)}
                      >
                        Go back
                      </button>
                      <button
                        className={styles.primary}
                        disabled={busy}
                        onClick={() => finish(true)}
                      >
                        Finish anyway
                      </button>
                    </div>
                  ) : (
                    <button
                      className={`${styles.primary} ${styles.big}`}
                      disabled={busy}
                      onClick={() => finish(false)}
                    >
                      Done
                    </button>
                  )}
                  <button className={styles.link} onClick={nextFamily}>
                    Cancel, back to scanning
                  </button>
                </section>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
