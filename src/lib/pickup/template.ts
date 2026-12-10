import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD } from "./model";
// Staff check-in screen. Per request, set the coordinator flag and build stamp and inline the
// offline outbox so the page has no extra script fetch.
export function hostedHtml(coordinator: boolean) {
  const html = readFileSync(
    join(process.cwd(), "src/lib/pickup/staff-ui.html"),
    "utf8",
  );
  const outbox = readFileSync(
    join(process.cwd(), "public/pickup-outbox.js"),
    "utf8",
  );
  return html
    .replace('data-coordinator="false"', `data-coordinator="${coordinator}"`)
    // Digital packing has its own switch; its Manage card stays hidden until then.
    .replace(
      'id="packingCard" aria-labelledby="packingTitle" hidden',
      process.env.PACKING_ENABLED === "true"
        ? 'id="packingCard" aria-labelledby="packingTitle"'
        : 'id="packingCard" aria-labelledby="packingTitle" hidden',
    )
    .replace(/const clientBuild = "[^"]+";/, `const clientBuild = "${BUILD}";`)
    // The local sandbox marks every screen, so practice is never mistaken for a real day.
    .replace(
      /<body([^>]*)>/,
      (tag) =>
        process.env.NEXT_PUBLIC_SANDBOX === "true"
          ? `${tag}<div style="background:#b25c12;color:#fff;text-align:center;font:600 14px system-ui;padding:6px">SANDBOX: fictional families for practice. Nothing here is real.</div>`
          : tag,
    )
    .replace("<script>", () => "<script>" + outbox + "</script><script>");
}
