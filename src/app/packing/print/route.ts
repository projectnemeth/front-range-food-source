import { NextResponse, type NextRequest } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { coordinator, enabled as pickupEnabled } from "@/lib/pickup/auth";
import { pickupFailure } from "@/lib/pickup/api";
import { dateSchema } from "@/lib/packing/model";
import { renderSheets } from "@/lib/packing/print";
import { PackingError, PackingStore } from "@/lib/packing/store";
import { PickupStore } from "@/lib/pickup/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const store = new PackingStore(adminDb);

export async function GET(request: NextRequest) {
  try {
    pickupEnabled();
    if (process.env.PACKING_ENABLED !== "true")
      throw new PackingError(404, "Digital packing is not switched on.");
    try {
      await coordinator(request);
    } catch {
      return NextResponse.redirect(new URL("/pickup/manage", request.url));
    }
    const params = request.nextUrl.searchParams;
    const pickupDate = dateSchema.parse(params.get("date"));
    const layout = params.get("layout") === "B" ? "B" : "A";
    const only = params.get("code");
    const orders = (await store.ordersFor(pickupDate)).filter(
      (o) => !o.missingFromLatestImport && (!only || o.code === only),
    );
    const noShow = await new PickupStore(adminDb).noShowLookup(pickupDate);
    const html = await renderSheets({
      pickupDate,
      layout,
      origin: request.nextUrl.origin,
      orders: orders.map((o) => ({
        ...o,
        noShow:
          noShow({ foodBankId: o.content.foodBankId, name: o.content.name })
            ?.status === "flagged",
      })),
    });
    return new NextResponse(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "private, no-store",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "same-origin",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    });
  } catch (error) {
    return pickupFailure(error);
  }
}
