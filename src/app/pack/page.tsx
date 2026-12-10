import type { Metadata } from "next";
import PackClient from "./PackClient";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Dry packing · Front Range Food Source" };

export default function PackPage() {
  if (process.env.PICKUP_HOSTED_ENABLED !== "true" || process.env.PACKING_ENABLED !== "true")
    return (
      <section style={{ padding: 24, fontFamily: "system-ui, sans-serif" }}>
        <h1>Dry packing</h1>
        <p>Digital packing is not switched on. Pack from the printed sheet.</p>
      </section>
    );
  return <PackClient />;
}
