import type { PickupEvent } from "./model";
// Parse explicit tab dates rather than relying on Firestore document order or host Date parsing.
export function pickupTabDate(label: string, fallbackYear: number): number {
  let month: number, day: number, year: number;
  const iso = label.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso)
    return pickupTabDate(iso[2] + "/" + iso[3] + "/" + iso[1], fallbackYear);
  const numeric = label
    .trim()
    .match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2}|\d{4}))?$/);
  const named = label.trim().match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/i);
  if (numeric) {
    month = Number(numeric[1]);
    day = Number(numeric[2]);
    year = numeric[3] ? Number(numeric[3]) : fallbackYear;
    if (year < 100) year += 2000;
  } else if (named) {
    month =
      [
        "jan",
        "feb",
        "mar",
        "apr",
        "may",
        "jun",
        "jul",
        "aug",
        "sep",
        "oct",
        "nov",
        "dec",
      ].indexOf(named[1].slice(0, 3).toLowerCase()) + 1;
    day = Number(named[2]);
    year = named[3] ? Number(named[3]) : fallbackYear;
  } else return -1;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? date.getTime()
    : -1;
}
export function newestPickupEvents(
  events: PickupEvent[],
  year: number,
): PickupEvent[] {
  return [...events].sort(
    (a, b) =>
      pickupTabDate(b.pickupDate || b.sourceTitle || b.label, year) -
        pickupTabDate(a.pickupDate || a.sourceTitle || a.label, year) ||
      b.sourceSheetId - a.sourceSheetId,
  );
}

// A tab titled without a year ("1/7") is enabled ahead of its pickup, or shortly after it
// for record-keeping. Take the earliest occurrence no more than LOOKBACK days before the
// moment it was enabled: a January tab enabled in December is next year's, and a
// late-December tab enabled in early January is last year's. An explicit year always wins.
const LOOKBACK = 120 * 86400000;
export function dateForPickup(title: string, anchor: Date): string | undefined {
  const year = pickupYear(anchor),
    today = Date.parse(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Denver",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(anchor),
    );
  const candidates = [year - 1, year, year + 1]
    .map((y) => pickupTabDate(title, y))
    .filter((value) => value >= 0);
  if (!candidates.length) return undefined;
  const chosen =
    candidates.find((value) => value >= today - LOOKBACK) ?? candidates.at(-1)!;
  return new Date(chosen).toISOString().slice(0, 10);
}

export function pickupYear(date: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Denver",
      year: "numeric",
    }).format(date),
  );
}
