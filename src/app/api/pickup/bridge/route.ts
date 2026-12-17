import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { enabled, matches } from "@/lib/pickup/auth";
import { PrintBridge, bridgeRequestSchema } from "@/lib/pickup/bridge";
import { pickupFailure } from "@/lib/pickup/api";
import { PickupError } from "@/lib/pickup/model";
export const runtime = "nodejs";
export const maxDuration = 60;
/** The packing computer's print bridge collects labels and reports results here. */
export async function POST(request: Request) {
  try {
    enabled();
    const secret = process.env.PICKUP_BRIDGE_SECRET;
    if (
      !secret ||
      secret.length < 32 ||
      !matches(request.headers.get("authorization") || "", "Bearer " + secret)
    )
      throw new PickupError(401, "Print bridge authentication required.");
    const body = bridgeRequestSchema.parse(await request.json());
    return NextResponse.json(await new PrintBridge(adminDb).handle(body), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    return pickupFailure(e);
  }
}
