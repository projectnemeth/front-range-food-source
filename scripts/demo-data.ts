// Fictional families and their orders, shared by the local sandbox (scripts/sandbox-seed.ts)
// and the practice data in the live database (scripts/practice-data.ts). No real people.
import { Temporal } from "@js-temporal/polyfill";
import { checklistConfig, freshKeys } from "../src/lib/catalog";
import { isDistributionDay } from "../src/lib/dates";
import { choiceColumns } from "../src/lib/fulfillment/form-choices";

// Repeatable "random" choices, so every run gives the same families and orders.
let state = 20261219;
export const rand = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
export const pick = <T,>(list: T[], n: number) => [...list].sort(() => rand() - 0.5).slice(0, n);
export const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

const FAMILIES: [string, string, number, number, number][] = [
  // first, last, adults, children, seniors
  ["Aaliyah", "Brooks", 1, 1, 0],
  ["Ahmed", "Rahimi", 2, 3, 0],
  ["Ana", "Silva", 1, 2, 0],
  ["Beatriz", "Moreno", 2, 2, 1],
  ["Carlos", "Mendoza", 2, 1, 0],
  ["Daniel", "Kim", 0, 0, 1],
  ["Dmitri", "Volkov", 2, 0, 0],
  ["Elena", "Petrova", 1, 1, 1],
  ["Esperanza", "Hernández Ruiz", 2, 3, 0],
  ["Fatima", "Yusuf", 1, 4, 0],
  ["Grace", "Whitfield", 0, 0, 2],
  ["Hannah", "Lee", 2, 2, 0],
  ["Isabel", "Cruz", 1, 0, 0],
  ["James", "O'Connor", 2, 2, 0],
  ["Keisha", "Johnson", 1, 3, 0],
  ["Liam", "Novak", 2, 1, 0],
  ["Maria Guadalupe", "Garcia Lopez", 3, 1, 1],
  ["Mei", "Chen", 2, 1, 1],
  ["Nadia", "Kovalenko", 1, 2, 0],
  ["Omar", "Haddad", 2, 2, 0],
  ["Patricia", "Gomez", 0, 0, 1],
  ["Robert", "Fischer", 1, 0, 1],
  ["Sofia", "Ramirez", 2, 3, 0],
  ["Tom", "Nguyen", 2, 1, 0],
];
const COUNTIES = ["Douglas", "Douglas", "Douglas", "Arapahoe", "El Paso", "Elbert"];
const STREETS = ["Juniper Ct", "Ridge Rd", "Founders Pkwy", "Plum Creek Dr", "Meadows Blvd", "Wolfensberger Rd"];

export interface DemoNaming {
  uid: (n: string) => string;
  email: (n: string) => string;
  foodBankId: (i: number) => string;
}

export function demoFamilies(naming: DemoNaming) {
  return FAMILIES.map(([first, last, adults, children, seniors], i) => {
    const n = String(i + 1).padStart(2, "0");
    return {
      uid: naming.uid(n),
      email: naming.email(n),
      first,
      last,
      name: `${first} ${last}`,
      // 555-01xx numbers are reserved for fiction.
      phone: `303555${String(100 + i).padStart(4, "0")}`,
      address: `${100 + i * 7} ${STREETS[i % STREETS.length]}, Castle Rock, CO 80104`,
      county: COUNTIES[i % COUNTIES.length],
      foodBankId: naming.foodBankId(i),
      familySize: { adults, children, seniors, total: adults + children + seniors },
      infant: children >= 3 && i % 2 === 1,
    };
  });
}
export type DemoFamily = ReturnType<typeof demoFamilies>[number];

/** The `count` distributions before `date`, oldest first. */
export function previousDistributions(date: string, count: number) {
  const out: string[] = [];
  let d = Temporal.PlainDate.from(date);
  while (out.length < count) {
    d = d.subtract({ days: 1 });
    if (isDistributionDay(d.toString())) out.unshift(d.toString());
  }
  return out;
}

const DRY = Object.entries(checklistConfig)
  .filter(([k]) => k !== "freshRefrigerated" && k !== "frozen")
  .flatMap(([, v]) => v);

/** An app order (the `orders` collection) as the order form would save it. */
export function orderFor(f: DemoFamily, batchId: string, pickupDate: string, createdAt: string, packed: boolean) {
  const selected = [
    ...pick(DRY, between(4, 14)),
    ...pick(checklistConfig.freshRefrigerated, between(2, 7)),
    ...pick(checklistConfig.frozen, between(0, 5)),
  ];
  const gf = f.familySize.total > 2 && rand() < 0.2 ? 1 : 0;
  const vegan = rand() < 0.1 ? 1 : 0;
  return {
    batchId,
    selectedItems: selected,
    otherItems: rand() < 0.25 ? pick(["No glass jars, please.", "Soft foods if possible.", "Allergic to peanuts (one child).", "Any rice is fine."], 1)[0] : "",
    confirmedPickup: true,
    disclaimerAgreed: true,
    disclaimerVersion: "2026-11-03",
    dietaryRestrictions: { hasRestrictions: gf + vegan > 0, glutenFreeCount: gf, veganCount: vegan },
    babyNeeds: f.infant
      ? { hasBaby: true, needs: { diapers: true, formula: true }, details: { diaperSize: "4", formulaType: "Similac Advance", other: "" } }
      : { hasBaby: false, needs: null, details: null },
    userId: f.uid,
    userName: f.name,
    userEmail: f.email,
    userPhone: f.phone,
    familySize: f.familySize,
    pickupDate,
    dryGoodsItems: selected.filter((k) => !freshKeys.has(k)),
    freshGoodsItems: selected.filter((k) => freshKeys.has(k)),
    createdAt,
    disclaimerAcceptedAt: createdAt,
    status: "PENDING",
    packingStatus: packed ? { dryGoods: "PACKED", freshGoods: "PACKED" } : { dryGoods: "PENDING", freshGoods: "PENDING" },
  };
}

/** Google Form response rows (39 columns), built from the form's real option labels. */
export function formRows(who: DemoFamily[], timestamp: (i: number) => string) {
  const col = (index: number) => choiceColumns.find((c) => c.index === index)!;
  const labels = (index: number, n: number) => pick(col(index).options, n).map((o) => o.label).join(", ");
  return who.map((f, i) => {
    const c = Array<string>(39).fill("");
    c[0] = timestamp(i);
    c[1] = f.foodBankId;
    c[2] = f.name;
    c[3] = f.address;
    c[4] = f.county;
    c[5] = f.email;
    c[6] = f.phone.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3");
    c[9] = String(f.familySize.total);
    c[10] = String(f.familySize.adults);
    c[11] = String(f.familySize.seniors);
    c[12] = String(f.familySize.children);
    if (i % 7 === 3) { c[14] = "Yes"; c[15] = "1"; }
    if (f.infant) {
      c[18] = "1";
      c[19] = col(19).options.map((o) => o.label).join(", ");
      c[20] = "Similac Advance";
      c[21] = "4";
    }
    if (i % 5 === 1) c[22] = pick(["No glass jars, please.", "Soft foods if possible.", "Allergic to peanuts (one child)."], 1)[0];
    c[23] = labels(23, between(3, 10));
    if (rand() < 0.5) c[24] = labels(24, between(1, 3));
    if (rand() < 0.7) c[25] = labels(25, between(1, 5));
    if (rand() < 0.4) c[26] = labels(26, 1);
    c[27] = labels(27, between(2, 7));
    if (rand() < 0.75) c[32] = labels(32, between(1, 5));
    return { rowNumber: i + 2, cells: c };
  });
}
