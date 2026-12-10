"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { db } from "@/lib/firebase";
import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  runTransaction,
  limit,
  getCountFromServer,
  where,
  Timestamp,
} from "firebase/firestore";
import { getCurrentBatchId } from "@/lib/batchUtils";
import { loadOrders, type Cursor } from "@/lib/admin-orders";
import type { Order } from "@/lib/schemas";
import { formatPickupDate, validDate } from "@/lib/dates";
import PrintLayout from "./PrintLayout";
import FulfillmentDetails from "@/components/FulfillmentDetails";
interface Batch {
  id: string;
  name: string;
  pickupDate?: string;
}
interface Account {
  uid: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  created: string;
}
// createdAt is an ISO string on current profiles and a Timestamp on legacy ones.
const createdOf = (v: unknown) =>
  typeof v === "string"
    ? v.slice(0, 10)
    : v instanceof Timestamp
      ? v.toDate().toISOString().slice(0, 10)
      : "";
export default function AdminDashboard() {
  const { user, profile, loading, profileError, refreshProfile } = useAuth();
  const { t, language } = useLanguage();
  const router = useRouter();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatch] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  // A missing composite index fails only the per-batch query, with its own fix.
  const [indexMissing, setIndexMissing] = useState(false);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [showAccounts, setShowAccounts] = useState(false);
  const [retry, setRetry] = useState(0);
  const [more, setMore] = useState(false);
  const [cursor, setCursor] = useState<Cursor>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState<Order[]>([]);
  const [updating, setUpdating] = useState<string | null>(null);
  const [families, setFamilies] = useState<number | null>(null);
  const [recent, setRecent] = useState<number | null>(null);
  const generation = useRef(0);
  const printRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (loading) return;
    if (!user || profile?.role !== "ADMIN") {
      if (!profileError) router.replace("/");
      return;
    }
    let cancelled = false;
    const initial = async () => {
      try {
        const since = new Date(Date.now() - 21 * 86400000);
        // createdAt is an ISO string on current profiles but a Timestamp (or a
        // Date, stored as a Timestamp) on legacy ones; Firestore compares values
        // only within one type, so count each representation separately.
        const [snap, current, all, newFamilies, legacyNewFamilies] =
          await Promise.all([
            getDocs(
              query(
                collection(db, "batches"),
                orderBy("createdAt", "desc"),
                limit(100),
              ),
            ),
            getCurrentBatchId(),
            getCountFromServer(collection(db, "users")),
            getCountFromServer(
              query(
                collection(db, "users"),
                where("createdAt", ">=", since.toISOString()),
              ),
            ),
            getCountFromServer(
              query(
                collection(db, "users"),
                where("createdAt", ">=", Timestamp.fromDate(since)),
              ),
            ),
          ]);
        if (cancelled) return;
        setBatches(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as Batch));
        setBatch(current || snap.docs[0]?.id || "*");
        setFamilies(all.data().count);
        setRecent(newFamilies.data().count + legacyNewFamilies.data().count);
      } catch {
        if (!cancelled) {
          setError(true);
          setBusy(false);
        }
      }
    };
    void initial();
    return () => {
      cancelled = true;
    };
  }, [loading, user, profile, profileError, router, retry]);
  useEffect(() => {
    if (batchId === null) return;
    let cancelled = false;
    const version = ++generation.current;
    const load = async () => {
      setBusy(true);
      setError(false);
      setSelected(new Set());
      setPrinting([]);
      setOrders([]);
      try {
        const result = await loadOrders(batchId);
        if (cancelled || version !== generation.current) return;
        setOrders(result.orders);
        setCursor(result.cursor);
        setMore(result.more);
        setIndexMissing(false);
      } catch (e) {
        console.error("Loading orders failed", e);
        if (cancelled) return;
        setError(true);
        setIndexMissing(
          (e as { code?: string }).code === "failed-precondition",
        );
      } finally {
        if (!cancelled) setBusy(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [batchId, retry]);
  const next = async () => {
    if (!batchId || busy) return;
    const version = generation.current;
    setBusy(true);
    try {
      const result = await loadOrders(batchId, cursor);
      if (version !== generation.current) return;
      setOrders((prev) => [...prev, ...result.orders]);
      setCursor(result.cursor);
      setMore(result.more);
    } catch {
      if (version === generation.current) setError(true);
    } finally {
      if (version === generation.current) setBusy(false);
    }
  };
  const packing = async (
    order: Order,
    kind: "dryGoods" | "freshGoods",
    checked: boolean,
  ) => {
    setUpdating(order.id);
    try {
      const status = checked ? "PACKED" : "PENDING";
      const ref = doc(db, "orders", order.id);
      // Rules require a complete packingStatus map. Legacy orders may lack the
      // map or a key, so write both keys from the latest stored values.
      await runTransaction(db, async (tx) => {
        const current = (await tx.get(ref)).data()?.packingStatus ?? {};
        const valid = (v: unknown) =>
          v === "PACKED" || v === "PENDING" ? v : "PENDING";
        tx.update(ref, {
          packingStatus: {
            dryGoods: valid(current.dryGoods),
            freshGoods: valid(current.freshGoods),
            [kind]: status,
          },
        });
      });
      setOrders((prev) =>
        prev.map((v) =>
          v.id !== order.id
            ? v
            : {
                ...v,
                packingStatus: {
                  dryGoods: v.packingStatus?.dryGoods ?? "PENDING",
                  freshGoods: v.packingStatus?.freshGoods ?? "PENDING",
                  [kind]: status,
                },
              },
        ),
      );
    } catch {
      setError(true);
    } finally {
      setUpdating(null);
    }
  };
  const toggleAccounts = async () => {
    setShowAccounts((v) => !v);
    if (accounts) return;
    try {
      const snap = await getDocs(query(collection(db, "users"), limit(200)));
      setAccounts(
        snap.docs
          .map((d) => {
            const u = d.data();
            return {
              uid: d.id,
              name:
                [u.firstName, u.lastName].filter(Boolean).join(" ") ||
                u.displayName ||
                "—",
              email: u.email ?? "",
              phone: u.phone ?? "",
              role: u.role ?? "",
              created: createdOf(u.createdAt),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    } catch (e) {
      console.error("Loading accounts failed", e);
      setShowAccounts(false);
      setError(true);
    }
  };
  const batchLabel = (b: Batch) =>
    b.pickupDate && validDate(b.pickupDate)
      ? b.name
      : `${b.name} · ${t("fix.oldBatch")}`;
  const print = useCallback(
    (list: Order[]) => {
      if (!list.length || error || busy) return;
      // Always a new array: printing the same list again (after a jam, say) must still
      // trigger the print effect, which React skips for an identical state value.
      setPrinting([...list]);
    },
    [busy, error],
  );
  useEffect(() => {
    if (!printing.length) return;
    const frame = requestAnimationFrame(() => {
      if (printRef.current?.querySelector("#print-container")) window.print();
    });
    return () => cancelAnimationFrame(frame);
  }, [printing]);
  if (profileError)
    return (
      <div className="page-medium notice notice-error flex items-center justify-between gap-md">
        <span>{t("fix.profileError")}</span>
        <button
          className="btn btn-secondary"
          onClick={() => void refreshProfile()}
        >
          {t("fix.retry")}
        </button>
      </div>
    );
  if (loading)
    return <p className="text-center text-muted">{t("common.loading")}</p>;
  if (profile?.role !== "ADMIN") return null;
  return (
    <div>
      <div className="no-print admin-head">
        <div className="flex justify-between items-center gap-md flex-wrap mb-lg">
          <h1 className="page-title">{t("admin.dashboard")}</h1>
          <Link
            href="/admin/settings"
            className="btn btn-secondary"
            data-tour="dashboard-settings"
          >
            {t("admin.settings")}
          </Link>
        </div>
        <div className="stat-row mb-lg" data-tour="dashboard-stats">
          <button
            type="button"
            className="stat stat-button"
            aria-expanded={showAccounts}
            onClick={() => void toggleAccounts()}
          >
            <b>{families ?? "—"}</b>
            <span>{t("fix.accounts")}</span>
          </button>
          <div className="stat">
            <b>{recent ?? "—"}</b>
            <span>{t("admin.newFamilies")}</span>
          </div>
          <div className="stat">
            <b>{orders.length}</b>
            <span>
              {t("fix.scope")}:{" "}
              {batchId === "*"
                ? t("fix.all")
                : (() => {
                    const b = batches.find((b) => b.id === batchId);
                    return b ? batchLabel(b) : "—";
                  })()}
            </span>
          </div>
        </div>
        {showAccounts && (
          <section className="card mb-lg">
            <h2 className="section-title">{t("fix.accountsTitle")}</h2>
            <p className="text-muted text-sm mb-md">{t("fix.accountsHelp")}</p>
            {!accounts ? (
              <p className="text-muted">{t("common.loading")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="admin-orders-table">
                  <thead>
                    <tr>
                      <th>{t("fix.household")}</th>
                      <th>{t("common.email")}</th>
                      <th>{t("register.phone")}</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {accounts.map((a) => (
                      <tr key={a.uid}>
                        <td>{a.name}</td>
                        <td>{a.email}</td>
                        <td>{a.phone || "—"}</td>
                        <td>
                          {a.role === "ADMIN" ? t("fix.admin") : ""}
                          {a.created && (
                            <span className="text-muted text-sm">
                              {" "}
                              {formatPickupDate(a.created, language)}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
        <div className="admin-toolbar mb-md">
          <label className="label admin-batch" data-tour="dashboard-batch">
            {t("admin.selectBatch")}
            <select
              className="input"
              value={batchId ?? ""}
              disabled={busy}
              onChange={(e) => setBatch(e.target.value)}
            >
              <option value="*">{t("fix.all")}</option>
              {batches.map((b) => (
                <option value={b.id} key={b.id}>
                  {batchLabel(b)}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-sm flex-wrap" data-tour="dashboard-print">
            <button
              className="btn btn-primary"
              disabled={busy || error || !orders.length}
              onClick={() => print(orders)}
            >
              {t("fix.print")}
            </button>
            <button
              className="btn btn-secondary"
              disabled={busy || error || !selected.size}
              onClick={() => print(orders.filter((o) => selected.has(o.id)))}
            >
              {t("fix.printSelected")} ({selected.size})
            </button>
          </div>
        </div>
        {error && (
          <div
            className="notice notice-error flex items-center justify-between gap-md mb-md"
            role="alert"
          >
            <span>
              {indexMissing ? t("fix.indexError") : t("fix.adminError")}
            </span>
            <button
              className="btn btn-secondary"
              onClick={() => setRetry((n) => n + 1)}
            >
              {t("fix.retry")}
            </button>
          </div>
        )}
        {busy && <p className="text-muted mb-md">{t("common.loading")}</p>}
        {!busy && !error && !orders.length && (
          <p className="notice mb-md">{t("admin.noOrdersFound")}</p>
        )}
        <div className="overflow-x-auto" data-tour="dashboard-orders">
          <table className="admin-orders-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label={t("fix.printSelected")}
                    checked={
                      orders.length > 0 && selected.size === orders.length
                    }
                    onChange={(e) =>
                      setSelected(
                        e.target.checked
                          ? new Set(orders.map((o) => o.id))
                          : new Set(),
                      )
                    }
                  />
                </th>
                <th>{t("fix.household")}</th>
                <th>{t("register.phone")}</th>
                <th>{t("fix.pickup")}</th>
                <th>{t("fix.dry")}</th>
                <th>{t("fix.fresh")}</th>
                <th>{t("fix.order")}</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={order.userName}
                      checked={selected.has(order.id)}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(order.id);
                          else next.delete(order.id);
                          return next;
                        })
                      }
                    />
                  </td>
                  <td>
                    <strong>{order.userName}</strong>
                    <p>{order.userEmail}</p>
                    <details>
                      <summary>{t("fix.details")}</summary>
                      <FulfillmentDetails order={order} t={t} />
                      <ul>
                        {(
                          order.selectedItems ?? [
                            ...(order.dryGoodsItems ?? []),
                            ...(order.freshGoodsItems ?? []),
                          ]
                        ).map((k) => (
                          <li key={k}>{t(`request.items.${k}`)}</li>
                        ))}
                      </ul>
                      <p>{order.otherItems || order.items}</p>
                    </details>
                  </td>
                  <td>{order.userPhone || t("fix.notRecorded")}</td>
                  <td>{formatPickupDate(order.pickupDate, language)}</td>
                  {(["dryGoods", "freshGoods"] as const).map((kind) => (
                    <td key={kind}>
                      <label>
                        <input
                          type="checkbox"
                          disabled={updating === order.id}
                          checked={order.packingStatus?.[kind] === "PACKED"}
                          onChange={(e) =>
                            void packing(order, kind, e.target.checked)
                          }
                        />{" "}
                        {t("fix.packed")}
                      </label>
                    </td>
                  ))}
                  <td>
                    <button
                      disabled={busy || error}
                      onClick={() => print([order])}
                    >
                      {t("fix.printSelected")}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {more && (
          <button disabled={busy || error} onClick={() => void next()}>
            {t("fix.more")}
          </button>
        )}
      </div>
      <div ref={printRef}>
        <PrintLayout orders={printing} t={t} language={language} />
      </div>
    </div>
  );
}
