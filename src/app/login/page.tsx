"use client";

import { useState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useLanguage } from "@/context/LanguageContext";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();
  const { t } = useLanguage();

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    try {
      await signInWithEmailAndPassword(auth, email, password);
      router.push("/"); // Redirect to home/dashboard after login
    } catch (err: unknown) {
      setError(t("fix.loginFailed"));
      console.error(err);
    }
  };

  return (
    <div className="page-narrow">
      <div className="card">
        <h1 className="card-title mb-lg">{t("common.login")}</h1>
        {error && (
          <p className="notice notice-error mb-md" role="alert">
            {error}
          </p>
        )}
        <form onSubmit={handleLogin} className="flex flex-col gap-md">
          <div>
            <label className="label" htmlFor="login-email">
              {t("common.email")}
            </label>
            <input
              id="login-email"
              type="email"
              autoComplete="username"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
            />
          </div>
          <div>
            <div className="flex justify-between items-center">
              <label className="label" htmlFor="login-password">
                {t("common.password")}
              </label>
              <Link href="/forgot-password" className="link text-sm mb-xs">
                {t("home.forgotPassword")}
              </Link>
            </div>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>
          <button type="submit" className="btn btn-primary btn-block mt-sm">
            {t("common.login")}
          </button>
        </form>
      </div>
      <p className="text-center mt-lg text-muted">
        {t("home.noAccount")}{" "}
        <Link href="/register" className="link">
          {t("home.registerHere")}
        </Link>
      </p>
    </div>
  );
}
