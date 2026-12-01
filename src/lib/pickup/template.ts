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
    .replace(/const clientBuild = "[^"]+";/, `const clientBuild = "${BUILD}";`)
    .replace("<script>", () => "<script>" + outbox + "</script><script>");
}
