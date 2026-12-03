// Fake /api/pickup backend. Mirrors the hosted server's method names and response shapes.
function httpError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
export function fakeServer(build) {
  const event = { id: "event-1", label: "Sample pickup event", enabled: true };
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
    owner: true,
    devices: [],
    administrators: [
      { uid: "admin-1", email: "admin@example.test", name: null },
    ],
    coordinators: [],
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
            owner: server.admin && server.owner,
            email: server.admin ? "coordinator@example.test" : null,
            deviceLabel: server.deviceLabel,
            configured: true,
            station: "Packing station",
            events: event.enabled ? [event] : [],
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
            events: event.enabled ? [{ ...event, sourceSheetId: 101 }] : [],
          };
        case "configurePickupEvent":
          event.label = q.label;
          event.enabled = true;
          return {
            eventId: event.id,
            message: "Pickup event saved. Nothing was imported or printed.",
          };
        case "listRegistrations":
          if (!event.enabled)
            throw httpError("Select an enabled pickup event.", 409);
          return records;
        case "retirePickupEvent":
          if (q.eventId !== event.id || !event.enabled)
            throw httpError("That pickup event is already closed.", 409);
          event.enabled = false;
          return {
            message: `Closed “${event.label}”. Staff no longer see it; its attendance history is kept.`,
          };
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
          return server.devices;
        case "listCoordinators":
          if (!server.owner)
            throw httpError(
              "Only an application administrator can manage coordinator access.",
              403,
            );
          return {
            administrators: server.administrators,
            coordinators: server.coordinators,
          };
        case "grantCoordinator": {
          if (!server.owner)
            throw httpError(
              "Only an application administrator can manage coordinator access.",
              403,
            );
          const email = q.email.toLowerCase();
          const created = email.startsWith("new");
          server.coordinators.push({
            uid: "uid-" + email,
            email,
            name: null,
            grantedAt: new Date().toISOString(),
          });
          return {
            created,
            emailSent: created,
            message: created
              ? `Account created for ${email}.`
              : `${email} can now sign in at /pickup/manage with their existing password.`,
          };
        }
        case "revokeCoordinator":
          server.coordinators = server.coordinators.filter(
            (c) => c.uid !== q.uid,
          );
          return { message: "Coordinator access removed." };
        case "revokeDevice":
          return { id: q, revokedAt: new Date().toISOString() };
      }
      throw httpError("Unknown method " + method);
    },
  };
  return server;
}
// In-memory stand-in for the outbox's IndexedDB store.
export function fakeIndexedDB() {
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
