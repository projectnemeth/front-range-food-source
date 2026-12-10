import { Temporal } from "@js-temporal/polyfill";
export const BUSINESS_ZONE = "America/Denver";
export function validDate(value: string): boolean {
  try {
    return (
      /^\d{4}-\d{2}-\d{2}$/.test(value) &&
      Temporal.PlainDate.from(value).toString() === value
    );
  } catch {
    return false;
  }
}
export function formatPickupDate(value?: string, language = "en"): string {
  if (!value || !validDate(value)) return "—";
  return new Intl.DateTimeFormat(language, { timeZone: "UTC" }).format(
    new Date(`${value}T12:00:00Z`),
  );
}
// An explicit offset can resolve a repeated fall-back hour; nonexistent times always fail.
export function denverInstant(local: string, offset?: string): string {
  return Temporal.ZonedDateTime.from(
    `${local}${offset ?? ""}[${BUSINESS_ZONE}]`,
    { disambiguation: "reject", offset: "reject" },
  )
    .toInstant()
    .toString();
}
export function denverLocal(instant?: string): string {
  return instant
    ? Temporal.Instant.from(instant)
        .toZonedDateTimeISO(BUSINESS_ZONE)
        .toPlainDateTime()
        .toString()
        .slice(0, 16)
    : "";
}
export function orderingOpen(
  settings: { isFormOpen?: boolean | null },
  batch:
    | { pickupDate?: string; scheduledOpen?: string; scheduledClose?: string }
    | undefined,
  now = Date.now(),
): boolean {
  if (
    !batch?.pickupDate ||
    !validDate(batch.pickupDate) ||
    settings.isFormOpen === false
  )
    return false;
  if (settings.isFormOpen === true) return true;
  if (!batch.scheduledOpen || !batch.scheduledClose) return false;
  return (
    Date.parse(batch.scheduledOpen) <= now &&
    now < Date.parse(batch.scheduledClose)
  );
}
// Distributions are on the first and third Saturdays of the month. Ordering for one
// opens the Monday after the previous distribution and closes the Tuesday before it.
export const ORDERING_OPENS_AT = "09:00";
export const ORDERING_CLOSES_AT = "09:00";
export function isDistributionDay(value: string): boolean {
  if (!validDate(value)) return false;
  const date = Temporal.PlainDate.from(value);
  return (
    date.dayOfWeek === 6 &&
    (date.day <= 7 || (date.day >= 15 && date.day <= 21))
  );
}
function nextDistributionAfter(date: Temporal.PlainDate): Temporal.PlainDate {
  let d = date.add({ days: 1 });
  while (!isDistributionDay(d.toString())) d = d.add({ days: 1 });
  return d;
}
function previousDistributionBefore(
  date: Temporal.PlainDate,
): Temporal.PlainDate {
  let d = date.subtract({ days: 1 });
  while (!isDistributionDay(d.toString())) d = d.subtract({ days: 1 });
  return d;
}
/** The usual ordering window for a pickup date, as Denver datetime-local strings. */
export function orderingWindow(pickupDate: string): {
  open: string;
  close: string;
} {
  const pickup = Temporal.PlainDate.from(pickupDate);
  const open = previousDistributionBefore(pickup).add({ days: 2 });
  const close = pickup.subtract({ days: 4 });
  return {
    open: `${open.toString()}T${ORDERING_OPENS_AT}`,
    close: `${close.toString()}T${ORDERING_CLOSES_AT}`,
  };
}
/**
 * The pickup a new batch is most likely for: the first distribution Saturday after
 * every pickup already set up whose ordering window has not closed yet.
 */
export function suggestedPickup(
  existing: (string | undefined)[] = [],
  now = Date.now(),
): { pickupDate: string; open: string; close: string } {
  const today = Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(BUSINESS_ZONE)
    .toPlainDate();
  let after = today.subtract({ days: 1 });
  for (const value of existing)
    if (
      value &&
      validDate(value) &&
      Temporal.PlainDate.compare(value, after) > 0
    )
      after = Temporal.PlainDate.from(value);
  for (let i = 0; i < 24; i++) {
    const pickup = nextDistributionAfter(after);
    const window = orderingWindow(pickup.toString());
    if (Date.parse(denverInstant(window.close)) > now)
      return { pickupDate: pickup.toString(), ...window };
    after = pickup;
  }
  throw new Error("No upcoming distribution found");
}
