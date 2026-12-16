"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/client-api";
import {
  formatPickupDate,
  isDistributionDay,
  suggestedPickup,
  validDate,
} from "@/lib/dates";
import { message } from "@/lib/messages";
interface Batch {
  id: string;
  pickupDate: string;
  scheduledOpen: string;
  scheduledClose: string;
}
interface Settings {
  isFormOpen: boolean | null;
  open: boolean;
  activeBatch: Batch | null;
  pendingBatch: Batch | null;
}
export default function AdminSettings() {
  const { user, profile, loading, profileError, refreshProfile } = useAuth();
  const { t, language } = useLanguage();
  const router = useRouter();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [pickupDate, setPickupDate] = useState("");
  const [scheduledOpen, setOpen] = useState("");
  const [scheduledClose, setClose] = useState("");
  const [openOffset, setOpenOffset] = useState("");
  const [closeOffset, setCloseOffset] = useState("");
  const [suggested, setSuggested] = useState(false);
  // Whether the create form holds a date the admin chose (or one already suggested).
  const filled = useRef(false);
  // One ID per batch-creation submission: kept across retries, renewed after
  // success or when the form changes so distinct requests are never merged.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const renewRequest = () => setRequestId(crypto.randomUUID());
  const load = useCallback(async () => {
    try {
      const next = await api<Settings>("/api/admin/settings");
      setSettings(next);
      setError("");
      // Prefill the next first/third-Saturday pickup until the admin types their own.
      if (!filled.current) {
        filled.current = true;
        const s = suggestedPickup([
          next.activeBatch?.pickupDate,
          next.pendingBatch?.pickupDate,
        ]);
        setPickupDate(s.pickupDate);
        setOpen(s.open);
        setClose(s.close);
        setOpenOffset("");
        setCloseOffset("");
        setSuggested(true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "serverError");
    }
  }, []);
  useEffect(() => {
    if (loading) return;
    if (!user || profile?.role !== "ADMIN") {
      if (!profileError) router.replace("/");
      return;
    }
    const timer = setTimeout(() => void load(), 0);
    return () => clearTimeout(timer);
  }, [loading, user, profile, profileError, router, load]);
  const save = async (body: unknown, onSuccess?: () => void) => {
    if (saving) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      await api("/api/admin/settings", body);
      onSuccess?.();
      await load();
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "serverError");
    } finally {
      setSaving(false);
    }
  };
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
  // A batch from the old system can lack a pickup date; the server refuses to open,
  // close or reschedule it, so the controls must not pretend otherwise.
  const usable =
    !!settings?.activeBatch && validDate(settings.activeBatch.pickupDate ?? "");
  const when = (iso: string) =>
    new Date(iso).toLocaleString(language, {
      timeZone: "America/Denver",
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  return (
    <div className="page-medium flex flex-col gap-lg">
      <div className="flex justify-between items-center gap-md flex-wrap">
        <h1 className="page-title">{t("settings.title")}</h1>
        <Link href="/admin" className="btn btn-secondary">
          {t("common.backToDashboard")}
        </Link>
      </div>
      {error && (
        <div
          className="notice notice-error flex items-center justify-between gap-md"
          role="alert"
        >
          <span>{message(language, error)}</span>
          <button className="btn btn-secondary" onClick={() => void load()}>
            {t("fix.retry")}
          </button>
        </div>
      )}
      <section className="card" data-tour="settings-status">
        {!settings && !error && (
          <p className="text-muted">{t("common.loading")}</p>
        )}
        {settings && (
          <>
            <h2 className="section-title">
              {t("fix.active")}:{" "}
              {settings.activeBatch
                ? formatPickupDate(settings.activeBatch.pickupDate, language)
                : t("fix.noBatch")}
            </h2>
            {settings.activeBatch &&
              !usable &&
              (settings.pendingBatch ? (
                // A pickup is already scheduled: nothing left to fix.
                <p className="notice notice-info mb-md" role="status">
                  {t("fix.undatedScheduled")}
                </p>
              ) : (
                <p className="notice notice-error mb-md" role="alert">
                  {t("fix.undatedBatch")}
                </p>
              ))}
            {usable && (
              <p
                className={`notice mb-md ${settings.open ? "" : "notice-info"}`}
                role="status"
              >
                <strong>
                  {settings.open ? t("fix.openNow") : t("fix.closedNow")}
                </strong>{" "}
                {settings.activeBatch!.scheduledOpen &&
                settings.activeBatch!.scheduledClose
                  ? `${t("fix.scheduleLine")}: ${when(settings.activeBatch!.scheduledOpen)} – ${when(settings.activeBatch!.scheduledClose)}`
                  : settings.isFormOpen == null
                    ? t("fix.noSchedule")
                    : ""}
              </p>
            )}
            <p className="mb-md">
              {t("settings.currentStatus")}:{" "}
              {settings.isFormOpen === true
                ? t("settings.open")
                : settings.isFormOpen === false
                  ? t("settings.closed")
                  : t("settings.scheduledMode")}
            </p>
            <div className="flex gap-sm flex-wrap" data-tour="settings-toggle">
              <button
                className="btn btn-primary"
                disabled={saving || !usable}
                onClick={() =>
                  void save({ action: "toggle", isFormOpen: true })
                }
              >
                {t("settings.openManually")}
              </button>
              <button
                className="btn btn-secondary"
                disabled={saving || !usable}
                onClick={() =>
                  void save({ action: "toggle", isFormOpen: false })
                }
              >
                {t("settings.closeManually")}
              </button>
            </div>
            <button
              className="btn btn-secondary mt-md"
              data-tour="settings-schedule"
              disabled={saving || !usable}
              onClick={() => void save({ action: "toggle", isFormOpen: null })}
            >
              {t("settings.returnToSchedule")}
            </button>
            {settings.pendingBatch && (
              <p className="notice notice-info mt-md">
                {t("fix.future")}:{" "}
                {formatPickupDate(settings.pendingBatch.pickupDate, language)}
                {settings.pendingBatch.scheduledOpen &&
                  ` · ${t("fix.scheduleLine")}: ${when(settings.pendingBatch.scheduledOpen)} – ${when(settings.pendingBatch.scheduledClose)}`}
              </p>
            )}
          </>
        )}
      </section>
      <section className="card" data-tour="settings-create">
        <h2 className="section-title">{t("fix.create")}</h2>
        <p className="text-muted">{t("fix.createHelp")}</p>
        {suggested && (
          <p className="notice notice-info mt-sm">{t("fix.suggestion")}</p>
        )}
        <p className="text-muted text-sm mb-md">{t("fix.zone")}</p>
        <form
          className="flex flex-col gap-md"
          onSubmit={(e) => {
            e.preventDefault();
            void save(
              {
                action: "create",
                requestId,
                pickupDate,
                scheduledOpen,
                scheduledClose,
                ...(openOffset ? { openOffset } : {}),
                ...(closeOffset ? { closeOffset } : {}),
              },
              () => {
                renewRequest();
                // Suggest the pickup after this one next time.
                filled.current = false;
              },
            );
          }}
        >
          <label className="label">
            {t("fix.pickup")}
            <input
              type="date"
              className="input"
              required
              value={pickupDate}
              onChange={(e) => {
                setPickupDate(e.target.value);
                setSuggested(false);
                renewRequest();
              }}
            />
          </label>
          {pickupDate && !isDistributionDay(pickupDate) && (
            <p className="notice notice-info" role="status">
              {t("fix.notDistributionDay")}
            </p>
          )}
          <label className="label">
            {t("settings.opensAt")}
            <input
              type="datetime-local"
              className="input"
              value={scheduledOpen}
              onChange={(e) => {
                setOpen(e.target.value);
                setSuggested(false);
                renewRequest();
              }}
            />
          </label>
          <label className="label">
            {t("settings.closesAt")}
            <input
              type="datetime-local"
              className="input"
              value={scheduledClose}
              onChange={(e) => {
                setClose(e.target.value);
                setSuggested(false);
                renewRequest();
              }}
            />
          </label>
          <label className="label">
            {t("fix.openOffset")}
            <input
              className="input"
              placeholder="-06:00"
              pattern="[+-][0-9]{2}:[0-9]{2}"
              value={openOffset}
              onChange={(e) => {
                setOpenOffset(e.target.value);
                renewRequest();
              }}
            />
          </label>
          <label className="label">
            {t("fix.closeOffset")}
            <input
              className="input"
              placeholder="-07:00"
              pattern="[+-][0-9]{2}:[0-9]{2}"
              value={closeOffset}
              onChange={(e) => {
                setCloseOffset(e.target.value);
                renewRequest();
              }}
            />
          </label>
          <button
            className="btn btn-primary mt-sm"
            disabled={saving || !settings}
          >
            {saving ? t("settings.saving") : t("fix.create")}
          </button>
        </form>
        {saved && (
          <p className="notice mt-md" role="status">
            {t("fix.saved")}
          </p>
        )}
      </section>
    </div>
  );
}
