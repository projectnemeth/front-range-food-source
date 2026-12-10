import type { Metadata } from "next";
import ManageClient from "./ManageClient";
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Saturday sheets & packing · Front Range Food Source" };

export default function PackingManagePage() {
  if (process.env.PICKUP_HOSTED_ENABLED !== "true" || process.env.PACKING_ENABLED !== "true")
    return (
      <section style={{ padding: 24, fontFamily: "system-ui, sans-serif" }}>
        <h1>Saturday sheets &amp; packing</h1>
        <p>Digital packing is not switched on.</p>
      </section>
    );
  return <ManageClient />;
}
