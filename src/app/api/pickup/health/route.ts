import { NextResponse } from "next/server";
import { getAdminServices } from "@/lib/firebase-admin";
import { FirebaseConfigurationError } from "@/lib/firebase-admin-config";
import { BUILD } from "@/lib/pickup/model";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Which print service labels use, and whether PICKUP_PRINT_PROVIDER was understood.
// Its value is never echoed: an unrecognized setting falls back to PrintNode.
function printSetting() {
  const raw = process.env.PICKUP_PRINT_PROVIDER;
  const value = raw?.trim();
  if (!value)
    return { printProvider: "printnode", printProviderSetting: "unset" };
  if (value === "bridge" || value === "printnode")
    return { printProvider: value, printProviderSetting: "recognized" };
  return { printProvider: "printnode", printProviderSetting: "unrecognized" };
}
export function GET() {
  try {
    getAdminServices();
    return NextResponse.json(
      {
        build: BUILD,
        firebaseConfigured: true,
        pickupEnabled: process.env.PICKUP_HOSTED_ENABLED === "true",
        configurationOnly: true,
        ...printSetting(),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        build: BUILD,
        firebaseConfigured: false,
        error:
          error instanceof FirebaseConfigurationError
            ? error.message
            : "Firebase server configuration is unavailable.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
