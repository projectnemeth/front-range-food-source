import QRCode from "qrcode";
import type { SheetItem } from "../fulfillment/order-sheet";
import type { PackingContent } from "./model";

// Saturday sheets for one distribution, printed on the office printer as one job,
// alphabetical by first name. Both layouts are two pages per family, page 2 for the
// meat team. A (digital): dry goods are packed on the iPad, so page 1 carries them
// only as a small backup list. B (paper): page 1 also has the dry goods as a tick-box
// checklist, so a volunteer can pack with a pen instead; the QR code still works.
export type Layout = "A" | "B";
/** noShow: the family is on the No Show list, so they get a pre-packed box instead. */
export type PrintOrder = { code: string; content: PackingContent; noShow?: boolean };

const esc = (s: unknown) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const packN = (n: number) => `pack ${plural(n, "item")}`;

export function formatPickupDate(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function household(c: PackingContent) {
  const h = c.household;
  const parts = [
    h.adults && plural(h.adults, "adult"),
    h.kids && plural(h.kids, "child", "children"),
    h.seniors && plural(h.seniors, "senior"),
    h.infants && plural(h.infants, "infant"),
  ].filter(Boolean);
  const total = h.total === null ? "Household size not given" : `Household of ${h.total}`;
  return `<b>${total}</b>${parts.length ? ` <span class="muted">(${parts.join(", ")})</span>` : ""}`;
}
const diet = (label: string, v: number | true | null) =>
  v === null ? null : v === true ? label : `${label}: ${v}`;
function flags(c: PackingContent) {
  const babyItems = c.dry.find((s) => s.heading === "Row 2: baby")?.items.length ?? 0;
  const out = [
    diet("Gluten free", c.glutenFree),
    diet("Vegan", c.vegan),
    babyItems || c.babyDetails.length ? "Baby items" : null,
  ].filter(Boolean);
  return out.length ? `<div class="flags">${out.map((x) => `<span>${esc(x)}</span>`).join("")}</div>` : "";
}
const itemLabel = (i: SheetItem) =>
  i.unrecognized ? `${esc(i.name)} <span class="check">(check)</span>` : esc(i.name);
const checks = (items: SheetItem[], cls: string, empty: string) =>
  items.length
    ? `<ul class="checks ${cls}">${items.map((i) => `<li><span class="box"></span><span>${itemLabel(i)}</span></li>`).join("")}</ul>`
    : `<p class="none">${esc(empty)}</p>`;

const NEWNOTE = `<div class="newnote"><b>NEW:</b> only the items this family asked for are listed. Pack everything on this sheet.</div>`;
const NOSHOWNOTE = `<div class="noshow"><b>NO SHOW: do not pack this order.</b> This family missed a pickup and gets a pre-packed box on Saturday instead.</div>`;
const PAPERNOTE = `<div class="newnote"><b>Pack on paper or on the iPad.</b> Paper: tick each item as it goes in, write the box count and your name, tape this page to the first box and put the boxes on the done table. iPad: scan the code.</div>`;
// The arrival label printed at check-in (2" x 3" stock, fed 3" wide) is stuck on
// page 1 on Saturday; the sheet marks its spot, with a little room to spare.
function header(o: PrintOrder, date: string, qr: string, paper = false) {
  const c = o.content;
  const name = c.name || "(no name given)";
  return `${o.noShow ? NOSHOWNOTE : paper ? PAPERNOTE : NEWNOTE}<header>
    <div class="name famname ${name.length > 22 ? "long" : ""}">${esc(name)}</div>
    <div class="hrow">
      <div class="who">
        <div class="meta">${esc(date)}${c.foodBankId ? ` · ID ${esc(c.foodBankId)}` : ""}</div>
        <div class="meta">${household(c)}</div>
        <div class="field">Boxes <span class="line"></span></div>
        ${paper ? `<div class="field small">Packed by <span class="line wide"></span></div>` : ""}
      </div>
      <div class="labelspot"><span>Saturday:<br>arrival label here</span></div>
      <div class="qr">${qr}<div>Scan to pack<br><b>${esc(o.code)}</b></div></div>
    </div>
  </header>${flags(c)}${c.note ? `<div class="notes"><b>Family note:</b> ${esc(c.note)}</div>` : ""}`;
}
const freshBlock = (c: PackingContent) => `<section>
    <h2>Saturday: fresh &amp; refrigerated · ${packN(c.fresh.length)} <small>pack when the family arrives</small></h2>
    ${checks(c.fresh, "big", "Nothing requested: no fresh items needed")}
  </section>`;
function dryBlock(c: PackingContent) {
  const groups = c.dry
    .map((s) => {
      const extra = s.heading === "Row 2: baby" ? c.babyDetails : [];
      const parts = [...s.items.map(itemLabel), ...extra.map(esc)];
      return parts.length ? `<div class="drygroup"><b>${esc(s.heading)}:</b> ${parts.join(", ")}</div>` : "";
    })
    .join("");
  return `<section class="dry">
    <h3>Dry goods: ${plural(c.counts.dry, "item")}, packed Thursday/Friday on the tablet <small>backup list</small></h3>
    ${groups || `<p class="none">No dry goods requested</p>`}
  </section>`;
}
/** Layout B: the dry goods as a checklist to pack from with a pen. */
function paperDryBlock(c: PackingContent) {
  const groups = c.dry
    .map((s) => {
      const details =
        s.heading === "Row 2: baby" && c.babyDetails.length
          ? `<p class="detail">${c.babyDetails.map(esc).join(" · ")}</p>`
          : "";
      return `<div class="drysection"><h4>${esc(s.heading)}</h4>${details}${checks(s.items, "", "")}</div>`;
    })
    .join("");
  return `<section>
    <h2>Thursday/Friday: dry goods · ${packN(c.counts.dry)} <small>tick each item as it goes in the box</small></h2>
    ${groups || `<p class="none">No dry goods requested: use one box for Saturday's items</p>`}
  </section>`;
}
function meatBlock(c: PackingContent, date: string, page: boolean, noShow = false) {
  const n = c.frozen.length;
  return `<div class="meat ${page ? "meatpage" : ""}">${noShow ? NOSHOWNOTE : ""}
    <div class="meathead">
      <div><div class="tag">MEAT &amp; FREEZER · ${n ? packN(n).toUpperCase() : "NOTHING TO PACK"}</div>
      <div class="name">${esc(c.name || "(no name given)")}</div>
      <div class="car">Car #: <span></span></div></div>
      <div class="meatmeta">${household(c)}<br>${esc(date)}${[diet("Gluten free", c.glutenFree), diet("Vegan", c.vegan)]
        .filter(Boolean)
        .map((x) => `<br>${esc(x)}`)
        .join("")}</div>
    </div>
    ${checks(c.frozen, page ? "big" : "", "Nothing requested: no meat box needed")}
    ${page ? `<p class="hand">Give this page to the meat team.</p>` : ""}
  </div>`;
}
const foot = (o: PrintOrder, label: string) =>
  `<footer>Order ${esc(o.code)} · ${esc(label)}</footer>`;

const CSS = `
@page { size: Letter; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "Helvetica Neue", Arial, sans-serif; color: #111; }
.page { width: 8.5in; height: 11in; position: relative; padding: 0.4in 0.45in; break-after: page; overflow: hidden; }
header { border-bottom: 2px solid #111; padding-bottom: 0.08in; }
.hrow { display: flex; gap: 0.18in; align-items: flex-start; margin-top: 4pt; }
.who { flex: 1; min-width: 0; }
.famname { font-size: 38pt; line-height: 1.02; } .famname.long { font-size: 30pt; }
.field { display: flex; align-items: flex-end; gap: 6pt; margin-top: 12pt; font-size: 20pt; font-weight: 800; }
.field .line { display: inline-block; width: 1.3in; height: 0.42in; border-bottom: 2px solid #111; }
.field.small { font-size: 14pt; margin-top: 10pt; } .field .line.wide { flex: 1; height: 0.32in; }
.labelspot { width: 3.1in; height: 2.1in; flex: none; border: 2px dashed #888; border-radius: 6pt; display: grid; place-items: center; text-align: center; color: #999; font-size: 11pt; line-height: 1.3; }
.name { font-size: 24pt; font-weight: 800; line-height: 1.05; }
.meta { font-size: 11pt; margin-top: 3pt; }
.muted { color: #555; font-weight: 400; }
.noshow { background: #111; color: #fff; border-radius: 4pt; padding: 6pt 10pt; font-size: 13pt; margin-bottom: 8pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.noshow b { font-size: 17pt; display: block; letter-spacing: 0.5pt; }
.newnote { border: 2px solid #111; border-radius: 4pt; padding: 3pt 8pt; font-size: 10.5pt; margin-bottom: 8pt; }
.qr { width: 1.05in; text-align: center; font-size: 8pt; line-height: 1.2; flex: none; }
.qr svg { width: 1.05in; height: 1.05in; display: block; margin-bottom: 3pt; }
.qr b { font-size: 11pt; letter-spacing: 1pt; }
.flags { display: flex; flex-wrap: wrap; gap: 6pt; margin-top: 7pt; }
.flags span { border: 1.5px solid #111; border-radius: 4pt; padding: 2pt 6pt; font-size: 10.5pt; font-weight: 700; }
.notes { margin-top: 7pt; font-size: 10.5pt; }
h2 { font-size: 13pt; margin: 12pt 0 5pt; } h3 { font-size: 10pt; margin: 12pt 0 3pt; color: #333; }
h2 small, h3 small { font-weight: 400; color: #555; font-size: 9pt; margin-left: 6pt; }
.checks { list-style: none; padding: 0; margin: 0; columns: 3; column-gap: 0.2in; font-size: 11pt; }
.checks li { break-inside: avoid; display: flex; align-items: center; gap: 6pt; padding: 3.5pt 0; }
.checks.big { font-size: 12.5pt; } .checks.big li { padding: 5pt 0; }
.box { width: 12pt; height: 12pt; border: 1.6px solid #111; border-radius: 2pt; flex: none; }
.big .box { width: 15pt; height: 15pt; }
.check { font-size: 8pt; color: #555; }
.none { font-size: 11pt; color: #555; font-style: italic; font-weight: 600; margin: 4pt 0; }
.dry { color: #333; }
.drysection { margin-bottom: 4pt; }
.drysection h4 { font-size: 9.5pt; margin: 6pt 0 1pt; text-transform: uppercase; letter-spacing: 0.5pt; color: #333; }
.drysection .checks { font-size: 12pt; columns: 4; column-gap: 0.15in; } .drysection .checks li { padding: 2.5pt 0; } .drysection .box { width: 14pt; height: 14pt; }
.detail { font-size: 10.5pt; font-weight: 700; margin: 1pt 0 2pt; }
.drygroup { font-size: 8.5pt; line-height: 1.3; margin-bottom: 2pt; }
footer { position: absolute; left: 0.45in; right: 0.45in; bottom: 0.25in; font-size: 7.5pt; color: #666; text-align: right; }
.meathead { display: flex; justify-content: space-between; align-items: flex-end; gap: 0.2in; border-bottom: 2px solid #111; padding-bottom: 5pt; margin-bottom: 6pt; }
.tag { font-size: 10pt; font-weight: 800; letter-spacing: 1.5pt; background: #111; color: #fff; display: inline-block; padding: 2pt 6pt; margin-bottom: 3pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.meatmeta { font-size: 10pt; text-align: right; line-height: 1.35; }
.meat .name { font-size: 20pt; }
.meatpage .meathead { display: block; } .meatpage .meatmeta { text-align: left; margin-top: 6pt; }
.meatpage .name { font-size: 40pt; } .meatpage .tag { font-size: 14pt; } .meatpage .meatmeta { font-size: 12pt; }
.meatpage .checks { columns: 2; font-size: 15pt; } .meatpage .checks li { padding: 8pt 0; } .meatpage .box { width: 18pt; height: 18pt; }
.car { margin-top: 5pt; font-size: 13pt; font-weight: 700; } .car span { display: inline-block; width: 0.8in; border-bottom: 1.5px solid #111; }
.meatpage .car { font-size: 18pt; margin-top: 8pt; } .meatpage .car span { width: 1.4in; }
.hand { margin-top: 18pt; font-size: 12pt; color: #333; }
#screen { font: 15px/1.4 system-ui, sans-serif; padding: 14px 18px; background: #f3f1ea; border-bottom: 1px solid #ccc; }
#screen button { font: inherit; padding: 6px 14px; }
#overflow { color: #9b1c1c; font-weight: 600; }
@media screen { body { background: #888; } .page { background: #fff; margin: 16px auto; box-shadow: 0 2px 8px #0005; } }
@media print { #screen { display: none; } }
`;

// Runs in the print page: warn (on screen only) about any sheet whose content is cut off.
const OVERFLOW_SCRIPT = `
addEventListener("load", () => {
  const cut = [...document.querySelectorAll(".page")].filter((p) =>
    [p].some((e) => e.scrollHeight > e.clientHeight + 1));
  const box = document.getElementById("overflow");
  if (cut.length) box.textContent = "Too long to fit, check before printing: " +
    [...new Set(cut.map((p) => p.dataset.name))].join(", ");
});`;

export async function renderSheets(options: {
  pickupDate: string;
  layout: Layout;
  origin: string;
  orders: PrintOrder[];
}) {
  const date = formatPickupDate(options.pickupDate);
  const pages: string[] = [];
  for (const o of options.orders) {
    const qr = await QRCode.toString(`${options.origin}/pack?c=${o.code}`, {
      type: "svg",
      margin: 0,
      errorCorrectionLevel: "M",
    });
    const c = o.content;
    const attrs = `class="page" data-name="${esc(c.name || o.code)}"`;
    const paper = options.layout === "B";
    pages.push(`<div ${attrs}>${header(o, date, qr, paper)}${paper ? paperDryBlock(c) + freshBlock(c) : freshBlock(c) + dryBlock(c)}
        ${paper ? "" : `<p class="hand" style="font-size:10pt">Tape this page to the first box. The meat page is behind it.</p>`}${foot(o, "page 1 of 2: tape to box")}</div>`);
    pages.push(`<div ${attrs}>${meatBlock(c, date, true, o.noShow)}${foot(o, "page 2 of 2: meat team")}</div>`);
  }
  const paper =
    options.layout === "B"
      ? "Paper packing: dry goods as a checklist. Plain paper, single-sided: two pages per family."
      : "Digital packing: dry goods on the iPad. Plain paper, single-sided: two pages per family.";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Saturday sheets · ${esc(date)}</title><style>${CSS}</style></head><body>
<div id="screen"><b>${plural(options.orders.length, "family", "families")}</b> · ${esc(date)} · layout ${options.layout}. ${esc(paper)}
<button onclick="print()">Print</button> <span id="overflow"></span></div>
${pages.join("\n")}
<script>${OVERFLOW_SCRIPT}</script></body></html>`;
}
