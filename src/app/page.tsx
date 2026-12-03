"use client";

import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import Link from "next/link";
import { auth } from "@/lib/firebase";
import BrandMark from "@/components/BrandMark";
import styles from "./home.module.css";

export default function HomePage() {
  const { user, profile, loading, profileError, refreshProfile } = useAuth();
  const { t } = useLanguage();

  if (loading)
    return (
      <p className="text-center text-muted mt-md">{t("common.loading")}</p>
    );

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
  if (user && !profile)
    return (
      <div className="page-medium card text-center">
        <Link href="/register" className="btn btn-primary">
          {t("fix.complete")}
        </Link>
      </div>
    );
  return (
    <div className={styles.home}>
      <section className={`card ${styles.hero}`}>
        <div className={styles.heroHead}>
          <BrandMark size={112} />
          <div>
            <h1 className="page-title">{t("home.welcome")}</h1>
            <p className="page-lede">{t("home.lede")}</p>
          </div>
        </div>

        {user ? (
          <div className={styles.signedIn}>
            <p className="mt-lg">
              {t("home.hello")},{" "}
              <strong>{user.displayName || user.email}</strong>
            </p>
            <div className={styles.actions}>
              <Link href="/request" className="btn btn-primary">
                {t("request.title")}
              </Link>
              {profile?.role === "ADMIN" && (
                <Link href="/admin" className="btn btn-secondary">
                  {t("home.adminLogin")}
                </Link>
              )}
              <button onClick={() => auth.signOut()} className="btn btn-quiet">
                {t("common.logout")}
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-lg text-muted">{t("home.pleaseLogin")}</p>
            <div className={styles.actions}>
              <Link href="/login" className="btn btn-primary">
                {t("common.login")}
              </Link>
              <Link href="/register" className="btn btn-secondary">
                {t("common.register")}
              </Link>
            </div>
          </>
        )}
      </section>

      {!user && (
        <section className={styles.steps} aria-labelledby="how-it-works">
          <h2 id="how-it-works" className="section-title">
            {t("home.stepsTitle")}
          </h2>
          <ol>
            {(["step1", "step2", "step3"] as const).map((key, i) => (
              <li key={key}>
                <span className={styles.number} aria-hidden="true">
                  {i + 1}
                </span>
                <span>{t(`home.${key}`)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
