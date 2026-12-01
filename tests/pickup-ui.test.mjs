// In-memory DOM tests of the staff check-in screen as served by /pickup, against a fake
// /api/pickup backend. These do not replace the Playwright browser tests.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { hostedHtml } from "../src/lib/pickup/template.ts";
import { BUILD } from "../src/lib/pickup/model.ts";
// Fake /api/pickup backend. Mirrors the hosted server's method names and response shapes.
function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function fakeServer(build) {
  const event = { id: "event-1", label: "Sample pickup event" };
  const records = [
    ["Maria Garcia", "(303) 555-0142", 5],
    ["James Thompson", "(720) 555-0118", 3],
    ["Amina Hassan", "(303) 555-0163", 6],
    ["David Martinez", "(720) 555-0194", 2],
    ["Elena Rodríguez", "(303) 555-0127", 4],
    ["Maria Garcia", "(720) 555-0185", 2],
  ].map((x, i) => ({
    id: "h-" + i,
    eventId: event.id,
    name: x[0],
    phone: x[1],
    phoneSearch: x[1].replace(/\D/g, ""),
    householdSize: x[2],
    revision: 1,
    errors: [],
    jobs: [],
    lastJob: null,
  }));
  Object.assign(records[5], {
    externalId: "ID-106",
    reviewRequired: true,
    groupKey: "group-1",
    errors: ["Repeated ID# needs coordinator review."],
    duplicateCandidates: [1, 2].map((n) => ({
      key: "h-candidate-" + n,
      name: "Maria Garcia",
      phone: "(720) 555-0185",
      phoneSearch: "7205550185",
      householdSize: n + 1,
      submittedAt: "Sample submission " + n,
      sourceRow: 6 + n,
      errors: [],
    })),
  });
  const server = {
    records,
    event,
    // Next print result: Submitted, Failed, Outcome unknown, or offline (accepted, never picked up).
    outcome: "Submitted",
    paired: true,
    admin: true,
    deviceLabel: null,
    calls: [],
    status() {
      return server.outcome === "offline" ? "Submitted" : server.outcome;
    },
    job(id) {
      const r = records.find((x) => x.jobs.some((j) => j.id === id));
      return r.jobs.find((j) => j.id === id);
    },
    requestAction(q) {
      const r = records.find((x) => x.id === q.id);
      if (!r) throw httpError("Registration not found.", 404);
      if (r.reviewRequired)
        throw httpError(
          "Coordinator review required before check-in or printing.",
          409,
        );
      const arriving = ["checkin", "checkinOnly"].includes(q.action);
      if (arriving && r.checkedInAt)
        return {
          reused: true,
          job: r.lastJob,
          arrival: r.arrival,
          checkedInAt: r.checkedInAt,
        };
      if (q.action === "advance" && r.jobs.some((j) => j.action === "advance"))
        return { reused: true, job: r.lastJob };
      if (arriving) {
        if (
          !q.arrival ||
          !/^\d{3}$/.test(q.arrival.number) ||
          !["blue", "orange"].includes(q.arrival.line)
        )
          throw httpError(
            "Choose this iPad’s car line and enter the 3-digit number before checking in.",
          );
        if (q.prepackedReason) {
          r.prepackedReason = q.prepackedReason;
          r.previousNoShow = q.prepackedReason === "noShow";
          r.pickupType = "prepacked";
        }
        r.checkedInAt = new Date().toISOString();
        r.arrival = q.arrival;
      }
      if (q.action === "reprint" && q.arrival && r.checkedInAt)
        r.arrival = q.arrival;
      if (q.action === "checkinOnly")
        return { job: null, arrival: r.arrival, checkedInAt: r.checkedInAt };
      const j = {
        id: "job-" + (1 + records.reduce((n, x) => n + x.jobs.length, 0)),
        providerId: 1001 + records.reduce((n, x) => n + x.jobs.length, 0),
        status: server.status(),
        action: q.action,
        revision: r.revision,
        copies: q.copies,
        createdAt: new Date().toISOString(),
        reason: q.reason,
        arrival:
          q.action === "advance" ? null : r.checkedInAt ? r.arrival : null,
      };
      r.jobs.unshift(j);
      r.lastJob = j;
      if (q.action === "checkin") r.arrivalJobId = j.id;
      return {
        job: j,
        arrival: r.arrival || null,
        checkedInAt: r.checkedInAt || null,
      };
    },
    // Methods that fail as if the service were briefly unreachable.
    unavailable: [],
    call(method, args) {
      server.calls.push(method);
      if (server.unavailable.includes(method))
        throw httpError("Service unavailable", 503);
      const q = args[0];
      switch (method) {
        case "getBootstrap":
          return { authMode: "devices", paired: server.paired };
        case "getBuild":
          return build;
        case "enrollDevice":
          if (String(q).replace(/\s/g, "") !== "123456")
            throw httpError(
              "That PIN is not valid. Ask a coordinator for a new one.",
            );
          Object.assign(server, {
            paired: true,
            admin: false,
            deviceLabel: "Car-line iPad 1",
          });
          return {
            label: server.deviceLabel,
            expiresAt: new Date(Date.now() + 180 * 86400000).toISOString(),
          };
        case "getStation":
          if (!server.paired && !server.admin)
            throw httpError("DEVICE_ACCESS_REQUIRED", 401);
          return {
            actor: server.deviceLabel ? "device:1" : "coordinator@example.test",
            admin: server.admin,
            deviceLabel: server.deviceLabel,
            configured: true,
            station: "Packing station",
            events: [event],
            lastSync: new Date().toISOString(),
          };
        case "getSetupChecklist":
          return {
            configVersion: "v1",
            checks: [
              {
                key: "storage",
                label: "Firebase storage",
                ok: true,
                detail: "Ready.",
              },
              {
                key: "source",
                label: "Response sheet",
                ok: true,
                detail: "Sample source tab.",
              },
            ],
            tabs: [{ sheetId: 101, title: "Sample pickup tab" }],
            events: [{ ...event, sourceSheetId: 101, enabled: true }],
          };
        case "configurePickupEvent":
          event.label = q.label;
          return {
            eventId: event.id,
            message: "Pickup event saved. Nothing was imported or printed.",
          };
        case "listRegistrations":
          return records;
        case "syncResponses":
          return {
            imported: records.length,
            unassigned: 0,
            needsReview: records.filter((r) => r.errors.length).length,
          };
        case "resolveDuplicate": {
          const r = records.find((x) => x.id === q.id);
          if (q.revision !== r.revision || q.groupKey !== r.groupKey)
            throw httpError("Responses changed. Refresh first.", 409);
          const c = r.duplicateCandidates.find((x) => x.key === q.candidateKey);
          if (!c) throw httpError("Select a response.");
          Object.assign(r, {
            name: c.name,
            phone: c.phone,
            phoneSearch: c.phoneSearch,
            householdSize: c.householdSize,
            reviewRequired: false,
            errors: [],
            revision: r.revision + 1,
            duplicateReview: { reason: q.reason, candidateKey: q.candidateKey },
          });
          return { message: "Response selected. Nothing was printed." };
        }
        case "checkPrintStatus": {
          const j = server.job(q);
          j.providerState =
            server.outcome === "Failed"
              ? "error"
              : ["Outcome unknown", "offline"].includes(server.outcome)
                ? "new"
                : "done";
          j.providerCheckedAt = new Date().toISOString();
          return { job: j, message: "Print service status updated." };
        }
        case "confirmPrinted": {
          const j = server.job(q);
          j.status = "Confirmed by staff";
          return j;
        }
        case "resumePrint": {
          const j = server.job(q);
          if (j.status === "Prepared") j.status = server.status();
          return j;
        }
        case "addWalkIn": {
          let r = records.find((x) => x.walkInToken === q.token);
          if (!r) {
            if (!String(q.name || "").trim())
              throw httpError("Name must contain 1–100 characters.");
            r = {
              id: "walkin-" + records.length,
              eventId: event.id,
              name: q.name.trim(),
              phone: q.phone || "No phone",
              phoneSearch: String(q.phone || "").replace(/\D/g, ""),
              householdSize: q.householdSize,
              revision: 1,
              errors: [],
              jobs: [],
              lastJob: null,
              walkIn: true,
              prepackedReason: q.prepackedReason || "walkUp",
              previousNoShow: q.prepackedReason === "noShow",
              pickupType: "prepacked",
              walkInToken: q.token,
            };
            records.push(r);
          }
          const result = server.requestAction({
            id: r.id,
            revision: 1,
            action: q.print === false ? "checkinOnly" : "checkin",
            copies: q.copies,
            token: q.token + "-arrive",
            arrival: q.arrival,
          });
          return { id: r.id, ...result };
        }
        case "requestAction":
          return server.requestAction(q);
        case "syncAttendanceToSource":
        case "installAttendanceSync":
          return { message: "Attendance export recorded." };
        case "createDeviceEnrollment":
          return {
            code: "123456",
            label: q.label,
            expiresAt: new Date(Date.now() + 600000).toISOString(),
          };
        case "listDeviceAccess":
          return [];
        case "revokeDevice":
          return { id: q, revokedAt: new Date().toISOString() };
      }
      throw httpError("Unknown method " + method);
    },
  };
  return server;
}
// In-memory stand-in for the outbox's IndexedDB store.
function fakeIndexedDB() {
  const rows = new Map();
  const db = {
    createObjectStore() {},
    transaction() {
      const tx = {
        objectStore: () => ({
          getAll: () => ({
            result: [...rows.values()].map((v) => structuredClone(v)),
          }),
          put: (v) => (
            rows.set(v.token, structuredClone(v)),
            { result: v.token }
          ),
          delete: (k) => (rows.delete(k), { result: undefined }),
        }),
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
  };
  return {
    rows,
    open() {
      const request = { result: db };
      setTimeout(() => {
        request.onupgradeneeded?.();
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
}
async function client(options = {}) {
  const roots = [];
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.style = {};
      this.attrs = {};
      this._text = "";
      this._value = "";
      this.disabled = false;
      this.hidden = false;
    }
    set textContent(v) {
      this._text = String(v);
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((x) => x.textContent).join("");
    }
    set value(v) {
      this._value = String(v);
    }
    get value() {
      if (this.tagName === "SELECT" && !this._value)
        return (
          (this.children.find((c) => c.selected) || this.children[0])?.value ||
          ""
        );
      return this._value;
    }
    append(...children) {
      this.children.push(...children);
    }
    prepend(...children) {
      this.children.unshift(...children);
    }
    replaceChildren(...children) {
      this.children = children;
      this._text = "";
    }
    setAttribute(k, v) {
      this.attrs[k] = v;
    }
    scrollIntoView() {}
  }
  const html = hostedHtml(!!options.coordinator);
  const server = fakeServer(BUILD);
  Object.assign(server, options.server || {});
  const indexedDB = fakeIndexedDB();
  for (const match of html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"[^>]*>/g)) {
    const node = new Element(match[1]);
    node.id = match[2];
    roots.push(node);
  }
  function all() {
    const nodes = [];
    function walk(n) {
      nodes.push(n);
      n.children.forEach(walk);
    }
    roots.forEach(walk);
    return nodes;
  }
  const document = {
    hidden: false,
    activeElement: null,
    getElementById: (id) => all().find((n) => n.id === id) || null,
    createElement: (t) => new Element(t),
    querySelectorAll: () =>
      all().filter(
        (n) =>
          ["BUTTON", "SELECT"].includes(n.tagName) ||
          (n.tagName === "INPUT" && n.type === "checkbox"),
      ),
  };
  for (const [id, value] of Object.entries({
    filter: "all",
    batchCopies: "3",
  }))
    document.getElementById(id).value = value;
  const listeners = { addEventListener() {} };
  document.addEventListener = () => {};
  const context = vm.createContext({
    document,
    window: listeners,
    navigator: { onLine: true },
    crypto: { randomUUID },
    confirm: () => true,
    indexedDB,
    // Test-only handle on the fake server's data, for arranging and asserting state.
    serverRecords: server.records,
    AbortSignal: { timeout: () => undefined },
    async fetch(url, init) {
      assert.equal(url, "/api/pickup");
      const { method, args } = JSON.parse(init.body);
      await null;
      try {
        const value = server.call(method, args);
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify(value),
        };
      } catch (e) {
        return {
          ok: false,
          status: e.status || 500,
          text: async () => JSON.stringify({ error: e.message }),
        };
      }
    },
    structuredClone,
    setTimeout: (fn) => setTimeout(fn, 0),
    setInterval() {},
    ...(options.globals || {}),
  });
  for (const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))
    vm.runInContext(script[1], context);
  await vm.runInContext("stationReady", context);
  return {
    c: context,
    server,
    indexedDB,
    document,
    get: (id) => document.getElementById(id),
    run: (code) => vm.runInContext(code, context),
  };
}
test("roster loads and search matches accents and phone digits", async () => {
  const f = await client();
  assert.equal(f.get("total").textContent, "6");
  f.get("search").value = "rodriguez";
  f.get("search").oninput();
  assert.match(f.get("list").textContent, /Elena Rodríguez/);
  assert.equal(f.run("visible().length"), 1);
  f.get("search").value = "0185";
  assert.equal(f.run("visible()[0].phone"), "(720) 555-0185");
});
test("arrival appears in packing view; advance printing does not create arrival", async () => {
  const f = await client();
  await f.run("api('requestAction',{id:'h-0',action:'advance',copies:3})");
  await f.run("refresh()");
  f.run("switchView('packing')");
  assert.match(f.get("queue").textContent, /No matching arrivals/);
  await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:3,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  assert.match(f.get("queue").textContent, /Maria Garcia/);
  assert.match(f.get("packingCount").textContent, /1 arrived/);
  assert.equal(f.get("checkinPanel").hidden, true);
});
test("unknown output gets attention and confirmation clears the print problem", async () => {
  const f = await client();
  f.server.outcome = "Outcome unknown";
  await f.run(
    "api('requestAction',{id:'h-2',action:'checkin',copies:1,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  f.run("switchView('packing')");
  assert.match(f.get("packingCount").textContent, /1 need attention/);
  assert.match(f.get("queue").textContent, /may have printed/);
  await f.run("api('confirmPrinted',serverRecords[2].lastJob.id)");
  await f.run("refresh()");
  assert.match(f.get("packingCount").textContent, /0 need attention/);
});
test("check-in-only arrival does not mistake advance labels for a packing notification", async () => {
  const f = await client();
  await f.run("api('requestAction',{id:'h-1',action:'advance',copies:2})");
  await f.run(
    "api('requestAction',{id:'h-1',action:'checkinOnly',copies:2,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  f.run("switchView('packing')");
  assert.match(f.get("queue").textContent, /No arrival label/);
  assert.match(f.get("packingCount").textContent, /1 need attention/);
});
test("refresh preserves copy selection, reprint reason, and expanded details", async () => {
  const f = await client();
  f.run("current='h-0';render()");
  f.get("copies").value = "1";
  f.get("reason").value = "Paper jam checked";
  f.get("otherActions").open = true;
  await f.run("refresh()");
  assert.equal(f.get("copies").value, "1");
  assert.equal(f.get("reason").value, "Paper jam checked");
  assert.equal(f.get("otherActions").open, true);
});
test("successful mutation followed by refresh failure does not invite repeating a saved action", async () => {
  const f = await client();
  f.run(
    "carLine='blue';arrivalDrafts.set('h-0',{number:'111',vehicle:'',line:null});current='h-0';render();refresh=async()=>{throw new Error('network dropped')}",
  );
  await f.run("action('checkin',records[0])");
  assert.match(f.get("feedback").textContent, /action was saved/);
  assert.equal(f.run("tokens.size"), 0);
  assert.equal(f.run("serverRecords[0].jobs.length"), 1);
});
test("expected/arrived filters and packing view are independent", async () => {
  const f = await client();
  await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:3,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  f.get("filter").value = "expected";
  assert.equal(f.run("visible().length"), 5);
  f.run("switchView('packing')");
  assert.match(f.get("packingCount").textContent, /1 arrived/);
});
test("coordinator resolves a repeated ID before check-in, without printing", async () => {
  const f = await client();
  f.run("current='h-5';render()");
  assert.match(f.get("detail").textContent, /Review repeated ID/);
  assert.equal(f.get("copies"), null);
  await assert.rejects(
    f.run(
      "rawPickupApi('requestAction',{id:'h-5',action:'checkin',copies:1,arrival:{number:'101',line:'blue',vehicle:''}})",
    ),
    /review required/,
  );
  f.get("duplicateChoice").value = "h-candidate-2";
  f.get("duplicateReason").value = "Confirmed revised household size";
  await f.run("resolveGroup(records[5])");
  assert.equal(f.run("serverRecords[5].householdSize"), 3);
  assert.equal(f.run("serverRecords[5].jobs.length"), 0);
  assert.ok(f.get("copies"));
  assert.match(f.get("feedback").textContent, /Nothing was printed/);
});
test("advance batch preflight blocks unresolved duplicates before sending any labels", async () => {
  const f = await client();
  f.run("records.forEach(r=>selected.add(r.id))");
  await f.get("batch").onclick();
  assert.match(f.get("feedback").textContent, /Nothing was sent/);
  assert.equal(f.run("serverRecords.reduce((n,r)=>n+r.jobs.length,0)"), 0);
});
test("coordinator setup loads a tab and updates the event label without importing or printing", async () => {
  const f = await client();
  await f.run("loadSetup()");
  assert.match(f.get("setupResult").textContent, /Setup checklist/);
  assert.equal(f.get("setupTab").value, "101");
  f.get("setupEventLabel").value = "Saturday rehearsal";
  await f.run("saveSetupEvent()");
  assert.equal(f.run("settings.events[0].label"), "Saturday rehearsal");
  assert.equal(f.run("serverRecords.reduce((n,r)=>n+r.jobs.length,0)"), 0);
  assert.match(
    f.get("feedback").textContent,
    /Nothing was imported or printed/,
  );
});
test("service diagnostics show spooling without confirming physical labels", async () => {
  const f = await client();
  await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:1,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  await f.run("checkJobStatus(serverRecords[0].lastJob.id)");
  f.run("switchView('packing')");
  assert.match(
    f.get("queue").textContent,
    /Sent to the printer at the packing station/,
  );
  assert.doesNotMatch(f.get("queue").textContent, /I saw these labels print/);
  assert.equal(f.run("serverRecords[0].lastJob.status"), "Submitted");
  assert.equal(f.run("serverRecords[0].jobs.length"), 1);
});
test("service error needs attention until a reprint is sent", async () => {
  const f = await client();
  await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:1,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  await f.run("refresh()");
  f.server.outcome = "Failed";
  await f.run("checkJobStatus(serverRecords[0].lastJob.id)");
  f.run("switchView('packing')");
  assert.match(f.get("packingCount").textContent, /1 need attention/);
  f.server.outcome = "Submitted";
  await f.run(
    "api('requestAction',{id:'h-0',action:'reprint',copies:1,reason:'Printer jammed'})",
  );
  await f.run("refresh()");
  assert.match(f.get("packingCount").textContent, /0 need attention/);
  assert.equal(f.run("serverRecords[0].jobs.length"), 2);
});
test("device gate clears household data and hides staff operations", async () => {
  const f = await client();
  f.run("showDeviceGate('Setup required')");
  assert.equal(f.get("staffApp").hidden, true);
  assert.equal(f.get("deviceGate").hidden, false);
  assert.equal(f.run("records.length"), 0);
  assert.equal(f.get("list").textContent, "");
  assert.equal(f.get("queue").textContent, "");
});
test("enrollment opens staff view without coordinator tools", async () => {
  const f = await client();
  f.run("showDeviceGate('Setup required')");
  f.get("deviceCode").value = "123456";
  await f.run("enrollThisDevice()");
  assert.equal(f.get("deviceGate").hidden, true);
  assert.equal(f.get("staffApp").hidden, false);
  assert.equal(f.get("adminTools").hidden, true);
  assert.equal(f.get("deviceCode").value, "");
  assert.equal(f.get("station").textContent, "Car-line iPad 1");
});
test("invalid enrollment keeps household operations hidden", async () => {
  const f = await client();
  f.run("showDeviceGate('Setup required')");
  f.get("deviceCode").value = "wrong";
  await f.run("enrollThisDevice()");
  assert.equal(f.get("staffApp").hidden, true);
  assert.equal(f.get("deviceGate").hidden, false);
  assert.equal(f.run("records.length"), 0);
  assert.ok(f.get("deviceMessage").textContent.length > 0);
});

const settle = async () => {
  for (let i = 0; i < 12; i++) await new Promise((r) => setTimeout(r, 5));
};
test("normal print is followed up automatically with no alert and no extra job", async () => {
  const f = await client();
  f.run(
    "carLine='blue';arrivalDrafts.set('h-3',{number:'123',vehicle:'',line:null});current='h-3';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-3'))");
  await settle();
  assert.equal(f.run("serverRecords[3].lastJob.providerState"), "done");
  assert.equal(f.run("printAlerts.size"), 0);
  assert.equal(f.get("printAlerts").children.length, 0);
  assert.equal(f.run("serverRecords[3].jobs.length"), 1);
});
test("offline print computer raises a persistent iPad alert without resending", async () => {
  const f = await client();
  f.server.outcome = "offline";
  f.run(
    "carLine='blue';arrivalDrafts.set('h-3',{number:'123',vehicle:'',line:null});current='h-3';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-3'))");
  assert.equal(f.run("serverRecords[3].lastJob.status"), "Submitted");
  await settle();
  assert.equal(f.run("printAlerts.size"), 1);
  assert.equal(f.get("printAlerts").hidden, false);
  assert.match(
    f.get("printAlerts").textContent,
    /Label problem: David Martinez/,
  );
  assert.match(f.get("printAlerts").textContent, /has not picked up/);
  assert.equal(f.run("serverRecords[3].jobs.length"), 1);
  assert.equal(f.run("serverRecords[3].lastJob.status"), "Submitted");
});
test("stalled print appears under needs attention once it has waited too long", async () => {
  const f = await client();
  await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:1,arrival:{number:'101',line:'blue',vehicle:''}})",
  );
  f.run(
    "serverRecords[0].lastJob.providerState='new';serverRecords[0].lastJob.createdAt=new Date(Date.now()-60000).toISOString();serverRecords[0].lastJob.providerCheckedAt=new Date().toISOString()",
  );
  await f.run("refresh()");
  f.run("switchView('packing')");
  assert.match(f.get("packingCount").textContent, /1 need attention/);
});
test("print service error raises an alert that can be dismissed and reviewed", async () => {
  const f = await client();
  f.run(
    "carLine='blue';arrivalDrafts.set('h-1',{number:'123',vehicle:'',line:null});current='h-1';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-1'))");
  f.server.outcome = "Failed";
  await settle();
  assert.equal(f.run("printAlerts.size"), 1);
  assert.match(f.get("printAlerts").textContent, /James Thompson/);
  assert.match(f.get("printAlerts").textContent, /reported a problem/);
  const card = f.get("printAlerts").children[0];
  const [review, dismiss] = card.children.filter((c) => c.tagName === "BUTTON");
  review.onclick();
  assert.equal(f.run("current"), "h-1");
  dismiss.onclick();
  assert.equal(f.run("printAlerts.size"), 0);
  assert.equal(f.get("printAlerts").hidden, true);
});
test("rejected or uncertain sends alert immediately and are not watched again", async () => {
  const f = await client();
  f.server.outcome = "Outcome unknown";
  f.run(
    "carLine='blue';arrivalDrafts.set('h-2',{number:'123',vehicle:'',line:null});current='h-2';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-2'))");
  assert.equal(f.run("printAlerts.size"), 1);
  assert.match(f.get("printAlerts").textContent, /Amina Hassan/);
  await settle();
  assert.equal(f.run("printAlerts.size"), 1);
  assert.equal(f.run("serverRecords[2].jobs.length"), 1);
});

test("check-in is blocked until this iPad has a line and a 3-digit number", async () => {
  const f = await client();
  f.run("carLine=null;current='h-4';render()");
  await f.run("action('checkin',records.find(r=>r.id==='h-4'))");
  assert.match(f.get("feedback").textContent, /Choose this iPad/);
  f.run("setLine('orange')");
  await f.run("action('checkin',records.find(r=>r.id==='h-4'))");
  assert.match(f.get("feedback").textContent, /3-digit number/);
  assert.equal(f.run("serverRecords[4].jobs.length"), 0);
});
test("on-screen keypad caps at three digits and check-in saves number, line and vehicle", async () => {
  const f = await client();
  f.run("setLine('orange');current='h-4';render()");
  const keys = () =>
    f
      .get("detail")
      .children.find((c) => c.className === "arrivalEditor")
      .children.find((c) => c.className === "keypad").children;
  for (const k of ["4", "0", "7", "9"])
    keys()
      .find((b) => b.textContent === k)
      .onclick();
  assert.equal(f.run("draftFor(records.find(r=>r.id==='h-4')).number"), "407");
  f.run(
    "setVehiclePart(draftFor(records.find(r=>r.id==='h-4')),'color','Grey');setVehiclePart(draftFor(records.find(r=>r.id==='h-4')),'type','SUV')",
  );
  assert.equal(
    f.run("draftFor(records.find(r=>r.id==='h-4')).vehicle"),
    "Grey SUV",
  );
  f.get("search").value = "Elena";
  await f.run("action('checkin',records.find(r=>r.id==='h-4'))");
  assert.equal(
    f.run("JSON.stringify(serverRecords[4].arrival)"),
    JSON.stringify({ number: "407", line: "orange", vehicle: "Grey SUV" }),
  );
  assert.equal(f.get("search").value, "");
  f.run("switchView('packing')");
  assert.match(f.get("queue").textContent, /#407 · Orange line · Grey SUV/);
  assert.equal(f.get("lineToggle").hidden, true);
});
test("line choice persists per iPad and a reused check-in reports the saved details", async () => {
  const f = await client();
  f.run(
    "setLine('blue');arrivalDrafts.set('h-0',{number:'222',vehicle:'Tan van',line:null});current='h-0';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-0'))");
  assert.equal(f.run("serverRecords[0].arrival.line"), "blue");
  const again = await f.run(
    "api('requestAction',{id:'h-0',action:'checkin',copies:1,arrival:{number:'333',line:'orange',vehicle:''}})",
  );
  assert.equal(again.reused, true);
  assert.equal(again.arrival.number, "222");
});
test("background refresh does not grey out buttons and stale reads are discarded", async () => {
  const f = await client();
  f.run("busy=false");
  const before = f.run("readSeq");
  const slow = f.run("quietRefresh()");
  assert.equal(f.run("busy"), false);
  await f.run("refresh()");
  await slow;
  assert.ok(f.run("readSeq") >= before + 2);
});
test("correcting car details for a reprint sends the corrected arrival", async () => {
  const f = await client();
  f.run(
    "setLine('blue');arrivalDrafts.set('h-1',{number:'500',vehicle:'',line:null});current='h-1';render()",
  );
  await f.run("action('checkin',records.find(r=>r.id==='h-1'))");
  f.run("current='h-1';render()");
  f.run(
    "const d=draftFor(records.find(r=>r.id==='h-1'));d.number='505';d.line='orange'",
  );
  f.get("reason").value = "Wrong number typed";
  await f.run("action('reprint',records.find(r=>r.id==='h-1'))");
  assert.equal(f.run("serverRecords[1].arrival.number"), "505");
  assert.equal(f.run("serverRecords[1].arrival.line"), "orange");
});

test("version line shows when screen and server match, and warns when they differ", async () => {
  const f = await client();
  await new Promise((r) => setTimeout(r, 20));
  assert.match(f.get("buildInfo").textContent, /screen and server match/);
  f.run("renderBuild(null)");
  assert.match(f.get("buildInfo").textContent, /Version mismatch/);
  assert.match(f.get("buildInfo").textContent, /Reload this page/);
});

test("walk-up form adds a Pre-Packed Pickup with line, number and household size", async () => {
  const f = await client();
  f.run("setLine('blue')");
  f.get("search").value = "Zed Newcomer";
  f.get("search").oninput();
  assert.match(
    f.get("list").textContent,
    /Add “Zed Newcomer” as a Pre-Packed Pickup/,
  );
  f.run("startWalkIn(document.getElementById('search').value)");
  assert.equal(f.run("walkInDraft.name"), "Zed Newcomer");
  f.run("walkInDraft.size=5;draftFor({id:WALKIN}).number='777';renderDetail()");
  assert.match(f.get("detail").textContent, /PRE-PACKED PICKUP/);
  await f.run("submitWalkIn()");
  const added = f.run("JSON.stringify(serverRecords.find(r=>r.walkIn))");
  const r = JSON.parse(added);
  assert.equal(r.name, "Zed Newcomer");
  assert.equal(r.householdSize, 5);
  assert.equal(r.arrival.number, "777");
  assert.equal(r.arrival.line, "blue");
  assert.equal(r.jobs.length, 1);
  f.run("switchView('packing')");
  assert.match(f.get("queue").textContent, /#777 · Blue line · PRE-PACKED/);
});
test("walk-up needs a name and number; phone-like search fills phone", async () => {
  const f = await client();
  f.run("setLine('orange');startWalkIn('(303) 555-0199')");
  assert.equal(f.run("walkInDraft.phone"), "(303) 555-0199");
  await f.run("submitWalkIn()");
  assert.match(f.get("feedback").textContent, /name/);
  f.run("walkInDraft.name='Pat Lee'");
  await f.run("submitWalkIn()");
  assert.match(f.get("feedback").textContent, /3-digit/);
  assert.equal(f.run("serverRecords.filter(r=>r.walkIn).length"), 0);
});

test("pre-packed checkboxes are exclusive and prior no-show remains arrived in both views", async () => {
  const f = await client();
  f.run("setLine('blue');startWalkIn('Returning Household')");
  assert.equal(f.get("prepacked-walkUp").checked, true);
  f.get("prepacked-noShow").checked = true;
  f.get("prepacked-noShow").onchange();
  assert.equal(f.get("prepacked-walkUp").checked, false);
  assert.equal(f.run("walkInDraft.prepackedReason"), "noShow");
  f.run("draftFor({id:WALKIN}).number='607';renderDetail()");
  await f.run("refresh()");
  assert.equal(f.get("prepacked-noShow").checked, true);
  await f.run("submitWalkIn()");
  const r = JSON.parse(
    f.run("JSON.stringify(serverRecords.find(r=>r.walkIn))"),
  );
  assert.ok(r.checkedInAt);
  assert.equal(r.previousNoShow, true);
  assert.match(f.get("list").textContent, /Arrived.*Previous No-Show/);
  assert.match(f.get("detail").textContent, /Arrived.*Previous No-Show/);
  f.run("switchView('packing')");
  assert.match(f.get("queue").textContent, /Previous No-Show/);
  f.run("switchView('checkin')");
  f.get("filter").value = "expected";
  assert.equal(f.run("visible().some(r=>r.previousNoShow)"), false);
});
test("existing expected household can check in as a previous no-show", async () => {
  const f = await client();
  f.run("setLine('orange');current='h-0';render()");
  f.get("prepacked-noShow").checked = true;
  f.get("prepacked-noShow").onchange();
  f.run("draftFor(records[0]).number='608';renderDetail()");
  await f.run("action('checkin',records[0])");
  assert.equal(f.run("serverRecords[0].previousNoShow"), true);
  assert.equal(f.run("serverRecords[0].pickupType"), "prepacked");
  assert.match(f.get("detail").textContent, /Previous No-Show/);
});
test("empty event explains source import rather than appearing to have an empty roster", async () => {
  const f = await client();
  f.run("serverRecords.length=0");
  await f.run("refresh()");
  assert.equal(f.get("emptyEvent").hidden, false);
  assert.match(f.get("emptyEvent").textContent, /Refresh source data/);
});

test("Previous No-Show filter finds saved check-ins and combines with name/phone search", async () => {
  const f = await client();
  assert.match(
    hostedHtml(false),
    /<option value="noShow">Previous No-Show<\/option>/,
  );
  f.run(
    "serverRecords[0].previousNoShow=true;serverRecords[0].checkedInAt=new Date().toISOString();serverRecords[2].prepackedReason='noShow'",
  );
  await f.run("refresh()");
  f.get("filter").value = "noShow";
  f.get("filter").onchange();
  assert.equal(f.run("visible().length"), 2);
  assert.equal(f.run("visible().some(r=>r.id==='h-1')"), false);
  f.get("search").value = "Garcia";
  assert.equal(f.run("visible().length"), 1);
  assert.equal(f.run("visible()[0].id"), "h-0");
  f.get("search").value = f.run("serverRecords[2].phoneSearch");
  assert.equal(f.run("visible()[0].id"), "h-2");
  f.get("search").value = "";
  f.get("filter").value = "arrived";
  assert.equal(f.run("visible().some(r=>r.id==='h-0')"), true);
  f.get("filter").value = "expected";
  assert.equal(f.run("visible().some(r=>r.id==='h-0')"), false);
});

test("an unpaired iPad sees only the pairing screen and loads no households", async () => {
  const f = await client({ server: { paired: false, admin: false } });
  assert.equal(f.get("deviceGate").hidden, false);
  assert.equal(f.get("staffApp").hidden, true);
  assert.equal(f.run("records.length"), 0);
  assert.ok(!f.server.calls.includes("listRegistrations"));
});
test("revoked or expired pairing returns the iPad to the pairing screen", async () => {
  const f = await client({
    server: { deviceLabel: "Car-line iPad 1", admin: false },
  });
  assert.equal(f.get("staffApp").hidden, false);
  f.server.call = () => {
    throw Object.assign(Error("DEVICE_ACCESS_REQUIRED: revoked"), {
      status: 401,
    });
  };
  await assert.rejects(f.run("rawPickupApi('listRegistrations','event-1')"));
  assert.equal(f.get("deviceGate").hidden, false);
  assert.equal(f.run("records.length"), 0);
});
test("a connection error at startup keeps a paired iPad paired instead of asking for a PIN", async () => {
  const f = await client({
    server: {
      deviceLabel: "Car-line iPad 1",
      admin: false,
      unavailable: ["getStation"],
    },
  });
  assert.equal(f.get("deviceGate").hidden, true);
  assert.equal(f.get("staffApp").hidden, false);
  assert.match(
    f.get("feedback").textContent,
    /saved authorization has been kept/,
  );
});
test("a check-in is saved to the outbox first and removed once the server confirms it", async () => {
  const f = await client();
  f.run(
    "carLine='blue';arrivalDrafts.set('h-0',{number:'321',vehicle:'',line:null});current='h-0';render()",
  );
  await f.run("action('checkin',records[0])");
  assert.equal(f.run("serverRecords[0].arrival.number"), "321");
  assert.equal(f.indexedDB.rows.size, 0);
  assert.equal(f.run("pendingCheckins.length"), 0);
});
