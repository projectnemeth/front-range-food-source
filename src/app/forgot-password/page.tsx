"use client";

import { useState } from "react";
import { sendPasswordResetEmail } from "firebase/auth";
import { auth } from "@/lib/firebase";
import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { t } = useLanguage();

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage("");
    setError("");
    setSubmitting(true);

    try {
      await sendPasswordResetEmail(auth, email);
      setMessage(t("forgotPassword.success"));
    } catch (err: unknown) {
      console.error(err);
      if (
        typeof err === "object" &&
        err &&
        "code" in err &&
        err.code === "auth/user-not-found"
      ) {
        setError(t("fix.resetFailed"));
      } else {
        setError(t("fix.resetFailed"));
      }
    }
    setSubmitting(false);
  };

  return (
    <div className="page-narrow">
      <div className="card">
        <h1 className="card-title mb-lg">{t("forgotPassword.title")}</h1>
        {message && (
          <p className="notice mb-md" role="status">
            {message}
          </p>
        )}
        {error && (
          <p className="notice notice-error mb-md" role="alert">
            {error}
          </p>
        )}
        <form onSubmit={handleReset} className="flex flex-col gap-md">
          <div>
            <label className="label" htmlFor="reset-email">
              {t("common.email")}
            </label>
            <input
              id="reset-email"
              type="email"
              autoComplete="username"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder={t("forgotPassword.instruction")}
            />
          </div>
          <button
            type="submit"
            className="btn btn-primary btn-block mt-sm"
            disabled={submitting}
          >
            {submitting
              ? t("forgotPassword.sending")
              : t("forgotPassword.sendLink")}
          </button>
        </form>
      </div>
      <p className="text-center mt-lg">
        <Link href="/login" className="link">
          {t("common.login")}
        </Link>
      </p>
    </div>
  );
}
