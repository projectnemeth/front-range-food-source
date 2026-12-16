import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { adminDb } from "@/lib/firebase-admin";
import { actor, coordinator, enabled as pickupEnabled, renewCookie, sameOrigin } from "@/lib/pickup/auth";
import { pickupFailure } from "@/lib/pickup/api";
import { buildOrderSheets } from "@/lib/fulfillment/order-sheet";
import { codeSchema, dateSchema, finishSchema, paperSchema, startSchema } from "@/lib/packing/model";
import { PackingError, PackingStore } from "@/lib/packing/store";
import { PickupStore } from "@/lib/pickup/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const store = new PackingStore(adminDb);
const pickups = new PickupStore(adminDb);
const headers = { "Cache-Control": "private, no-store" };

// Packing uses the pickup station's paired iPads and coordinator sign-in.
function enabled() {
  pickupEnabled();
  if (process.env.PACKING_ENABLED !== "true")
    throw new PackingError(404, "Digital packing is not switched on.");
}

const MAX_BODY = 3 * 1024 * 1024;
async function body(request: NextRequest) {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new PackingError(413, "The upload is too large.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new PackingError(400, "Invalid request.");
  }
}

const importSchema = z
  .object({
    action: z.literal("import"),
    pickupDate: dateSchema,
    headers: z.array(z.string().max(1000)).max(39),
    rows: z
      .array(
        z
          .object({
            rowNumber: z.number().int().min(2),
            cells: z.array(z.string().max(10000).nullable()).max(39),
          })
          .strict(),
      )
      .max(2000),
  })
  .strict();

export async function GET(request: NextRequest) {
  try {
    enabled();
    const params = request.nextUrl.searchParams;
    if (params.get("view") === "summary") {
      await coordinator(request);
      const date = dateSchema.parse(params.get("date"));
      const [summary, noShow] = await Promise.all([store.summary(date), pickups.noShowLookup(date)]);
      return NextResponse.json(
        {
          ...summary,
          orders: summary.orders.map((o) => ({
            ...o,
            noShow: noShow({ foodBankId: o.foodBankId, name: o.name })?.status ?? null,
          })),
        },
        { headers },
      );
    }
    const who = await actor(request);
    const order = await store.forTablet(codeSchema.parse(params.get("code")));
    const noShow = (await pickups.noShowLookup(order.pickupDate))(order)?.status === "flagged";
    const response = NextResponse.json({ ...order, noShow }, { headers });
    renewCookie(response, who);
    return response;
  } catch (error) {
    return pickupFailure(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    enabled();
    sameOrigin(request);
    const input = (await body(request)) as { action?: unknown };
    if (input?.action === "import") {
      const who = await coordinator(request);
      const command = importSchema.parse(input);
      // Contact columns (address, county, email, phone, language, ethnicity) are
      // never needed; blank them even if a browser sent them.
      const rows = command.rows.map((r) => ({
        rowNumber: r.rowNumber,
        cells: r.cells.map((v, i) => (i >= 3 && i <= 8 ? "" : v)),
      }));
      const built = buildOrderSheets({
        snapshot: { sheetTitle: "2025", columnCount: 39, headers: command.headers },
        pickupDate: command.pickupDate,
        practice: await store.isPractice(command.pickupDate),
        rows,
      });
      if (!built.layout.layoutMatches)
        throw new PackingError(
          422,
          "This file's columns don't match the order form. Download the form responses tab of the responses spreadsheet as CSV and try again. If the form's questions changed, the app needs updating first.",
        );
      const summary = await store.importSheets(command.pickupDate, built.sheets, {
        by: who.email || who.id,
        choicesVerified: built.choicesVerified,
        otherDates: built.otherDates,
        undated: built.undated,
      });
      return NextResponse.json({ ...summary, families: built.sheets.length }, { headers });
    }
    const who = await actor(request);
    let result: unknown;
    if (input?.action === "start") {
      const command = startSchema.parse(input);
      result = await store.start(command.code, command.packer);
    } else if (input?.action === "paper") {
      const command = paperSchema.parse(input);
      result = await store.recordPaper(command.code, {
        packer: command.packer,
        recordedBy: command.recordedBy ?? who.email ?? who.label ?? "Coordinator",
        boxes: command.boxes,
        unticked: command.unticked,
        device: who.label || who.id,
      });
    } else {
      const command = finishSchema.parse(input);
      result = await store.finish(command.code, {
        packer: command.packer,
        boxes: command.boxes,
        ticked: command.ticked,
        device: who.label || who.id,
      });
    }
    const response = NextResponse.json(result, { headers });
    renewCookie(response, who);
    return response;
  } catch (error) {
    return pickupFailure(error);
  }
}
