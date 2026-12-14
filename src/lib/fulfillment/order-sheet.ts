import { z } from "zod";
import { isPracticeId } from "../practice";
import headers from "./form-response-headers.json";
import { formResponseMapping } from "./form-response-review";
import { reviewPickupTimestamp } from "./pickup-window";
import { inspectSourceHeaders, sourcePreflightSchema } from "./source-preflight";
import { choiceColumns, formChoicesVerified, type Choice, type Stage } from "./form-choices";

// Turns Google Form responses into one Saturday sheet per family: the dry list for
// the Thursday/Friday tablet, the fresh checklist and the meat & freezer checklist.
// Only requested items are listed. No stock counts, allocations or shortages.

export type SheetItem = { name: string; unrecognized?: true };

const fold = (s: string) =>
  s.normalize("NFKC").toLocaleLowerCase("en-US").replace(/\s+/g, " ").trim();

/**
 * Split one checkbox cell into choices without splitting on every comma: labels
 * such as "Prepared Meals (Pizza, Lasagna, etc.) / Comidas Preparadas" contain
 * commas. A choice starts where a known English name starts; its Spanish part
 * runs to the next known choice. Unknown text (an unlisted option or the form's
 * "Other" answer) is kept verbatim and marked unrecognized.
 */
export function decodeChoices(cell: string, options: Choice[]): SheetItem[] {
  const text = cell.replace(/\s+/g, " ").trim();
  if (!text) return [];
  // Each choice matches on its exact form label, or failing that on its English
  // part. Longest first, so "Energy Drinks" wins over "Drinks".
  const candidates = options
    .flatMap((o) => [
      { text: fold(o.label), name: o.name },
      { text: fold(o.english ?? o.label.split("/")[0]), name: o.name },
    ])
    .filter((c) => c.text)
    .sort((a, b) => b.text.length - a.text.length);
  const lower = fold(text);
  // The choice (and how much text it covers) starting at `pos`, if any.
  const startsAt = (pos: number) => {
    const rest = lower.slice(pos);
    return candidates.find((c) => {
      if (!rest.startsWith(c.text)) return false;
      const next = rest.slice(c.text.length);
      return next === "" || /^\s*[/,]/.test(next);
    });
  };
  // fold() keeps length for ordinary text; fall back to treating the cell as one
  // unrecognized choice if normalization changed it.
  if (lower.length !== text.length) return [{ name: text, unrecognized: true }];

  const boundaries: number[] = [];
  const isBoundary = (pos: number) =>
    pos === 0 || (text.slice(pos - 2, pos) === ", " && startsAt(pos) !== undefined);
  for (let pos = 0; pos < text.length; pos++)
    if (isBoundary(pos)) boundaries.push(pos);

  const items: SheetItem[] = [];
  boundaries.forEach((start, i) => {
    const end = i + 1 < boundaries.length ? boundaries[i + 1] - 2 : text.length;
    const segment = text.slice(start, end).trim();
    const known = startsAt(start);
    if (known) {
      items.push({ name: known.name });
      // The Spanish half ends at the first comma outside parentheses; anything
      // after it is an unlisted choice and must not be swallowed.
      const rest = segment.slice(known.text.length);
      let depth = 0;
      for (let j = 0; j < rest.length; j++) {
        if (rest[j] === "(") depth++;
        else if (rest[j] === ")") depth = Math.max(0, depth - 1);
        else if (depth === 0 && rest.slice(j, j + 2) === ", ") {
          const extra = rest.slice(j + 2).trim();
          if (extra) items.push({ name: extra, unrecognized: true });
          break;
        }
      }
    } else if (segment)
      // Unknown text before the first known choice may itself hold several
      // choices; without the option list it cannot be split safely.
      items.push({ name: segment, unrecognized: true });
  });
  // Drop exact repeats of a known choice (Google Forms never repeats, a merged
  // edit might); keep unrecognized text as it came.
  return items.filter(
    (item, i) =>
      item.unrecognized ||
      items.findIndex((x) => !x.unrecognized && x.name === item.name) === i,
  );
}

const inputSchema = z
  .object({
    snapshot: sourcePreflightSchema.shape.snapshot,
    /** Only responses whose candidate pickup date matches are included. */
    pickupDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** A practice pickup (scripts/practice-data.ts): it takes the PRACTICE- rows, whatever their timestamp. */
    practice: z.boolean().optional(),
    rows: z
      .array(
        z
          .object({
            rowNumber: z.number().int().min(2),
            cells: z.array(z.string().max(10000).nullable()).max(39),
          })
          .strict(),
      )
      .max(5000),
  })
  .strict();

const count = (value: string) => {
  const n = Number(value.trim());
  return value.trim() && Number.isInteger(n) && n >= 0 ? n : null;
};
const yes = (value: string) => /^\s*(yes|s[ií])\b/i.test(value);

export type SheetSection = { heading: string; items: SheetItem[] };
export type OrderSheet = ReturnType<typeof buildSheet>;

function buildSheet(row: { rowNumber: number; cells: (string | null)[] }) {
  const cell = (i: number) => (row.cells[i] ?? "").trim();
  const sections = (stage: Stage) =>
    choiceColumns
      .filter((c) => c.stage === stage)
      .map((c) => ({ heading: c.heading, items: decodeChoices(cell(c.index), c.options) }))
      .filter((s) => s.items.length);
  const dry = sections("dry");
  const [fresh] = sections("fresh");
  const [frozen] = sections("frozen");
  // Formula type and diaper size belong with the baby choices on the dry list.
  const baby = dry.find((s) => s.heading === choiceColumns[0].heading);
  const babyDetails = [
    cell(21) && `Diaper/pull-up size: ${cell(21)}`,
    cell(20) && `Formula: ${cell(20)}`,
  ].filter(Boolean) as string[];
  if (babyDetails.length && !baby)
    dry.unshift({ heading: choiceColumns[0].heading, items: [] });

  const name = cell(31) || cell(2);
  const issues: string[] = [];
  if (!name) issues.push("missingName");
  if (cell(2) && cell(31) && fold(cell(2)) !== fold(cell(31)))
    issues.push("conflictingNames");
  if (cell(9) && cell(30) && cell(9) !== cell(30)) issues.push("conflictingHouseholdSizes");
  const all = [...dry, fresh, frozen].flatMap((s) => s?.items ?? []);
  if (all.some((i) => i.unrecognized)) issues.push("unrecognizedChoices");
  if (!all.length) issues.push("noItemRequests");
  const window = reviewPickupTimestamp(cell(0));
  if (window.status === "candidate" && window.boundaryClockReview)
    issues.push("boundaryClockReview");

  return {
    rowNumber: row.rowNumber,
    timestamp: cell(0),
    pickupDate: window.pickupDate,
    name,
    foodBankId: cell(1),
    household: {
      // The later answer (AE) is the one the form asks last; prefer it.
      total: count(cell(30)) ?? count(cell(9)),
      adults: count(cell(10)),
      seniors: count(cell(11)),
      kids: count(cell(12)),
      infants: count(cell(18)),
    },
    glutenFree: yes(cell(14)) ? (count(cell(15)) ?? (true as const)) : null,
    vegan: yes(cell(16)) ? (count(cell(17)) ?? (true as const)) : null,
    babyDetails,
    note: cell(22),
    dry,
    fresh: fresh?.items ?? [],
    frozen: frozen?.items ?? [],
    counts: {
      dry: dry.reduce((n, s) => n + s.items.length, 0),
      fresh: fresh?.items.length ?? 0,
      frozen: frozen?.items.length ?? 0,
    },
    issues,
  };
}

/**
 * Build the sheets for one distribution, sorted by name as typed (first name
 * first, matching the lobby tables). Responses for other dates are counted, not
 * returned. Repeated IDs or names are flagged for the coordinator, never merged.
 */
export function buildOrderSheets(input: unknown) {
  const parsed = inputSchema.parse(input);
  const layout = inspectSourceHeaders({
    snapshot: parsed.snapshot,
    mapping: formResponseMapping,
  });
  if (!layout.layoutMatches)
    return { layout, choicesVerified: formChoicesVerified, sheets: [], otherDates: 0, undated: 0 };
  const populated = parsed.rows.filter((r) => r.cells.some((v) => v?.trim()));
  const built = populated.map(buildSheet);
  // Practice rows go only to a practice pickup, and a practice pickup takes only them.
  const belongs = (s: OrderSheet) =>
    parsed.practice
      ? isPracticeId(s.foodBankId)
      : !isPracticeId(s.foodBankId) && s.pickupDate === parsed.pickupDate;
  const sheets = built
    .filter(belongs)
    .map((s) => (parsed.practice ? { ...s, pickupDate: parsed.pickupDate } : s));
  const undated = built.filter((s) => !belongs(s) && s.pickupDate === null).length;
  const repeated = (key: (s: OrderSheet) => string, issue: string) => {
    const seen = new Map<string, number>();
    for (const s of sheets) if (key(s)) seen.set(key(s), (seen.get(key(s)) ?? 0) + 1);
    for (const s of sheets) if ((seen.get(key(s)) ?? 0) > 1) s.issues.push(issue);
  };
  repeated((s) => s.foodBankId.replace(/^0+/, ""), "repeatedFoodBankId");
  repeated((s) => fold(s.name), "repeatedName");
  sheets.sort(
    (a, b) =>
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
      a.rowNumber - b.rowNumber,
  );
  return {
    layout,
    choicesVerified: formChoicesVerified,
    sheets,
    otherDates: built.length - sheets.length - undated,
    undated,
  };
}

/** How many families asked for each item, per section, most requested first. */
export function requestTotals(sheets: OrderSheet[]) {
  const totals = new Map<string, Map<string, number>>();
  const add = (heading: string, items: SheetItem[]) => {
    const section = totals.get(heading) ?? new Map<string, number>();
    for (const item of items)
      if (!item.unrecognized) section.set(item.name, (section.get(item.name) ?? 0) + 1);
    totals.set(heading, section);
  };
  for (const s of sheets) {
    for (const section of s.dry) add(section.heading, section.items);
    add("Fresh & refrigerated", s.fresh);
    add("Frozen meat & meals", s.frozen);
  }
  return choiceColumns
    .filter((c) => totals.get(c.heading)?.size)
    .map((c) => ({
      heading: c.heading,
      items: [...totals.get(c.heading)!]
        .map(([name, families]) => ({ name, families }))
        .sort((a, b) => b.families - a.families || a.name.localeCompare(b.name)),
    }));
}

export { headers as formResponseHeaders };
