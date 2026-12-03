"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { auth } from "@/lib/firebase";
import { createUserWithEmailAndPassword, updateProfile } from "firebase/auth";

import { COLORADO_COUNTIES } from "@/lib/counties";
import { useAuth } from "@/context/AuthContext";
import { api } from "@/lib/client-api";
import { message } from "@/lib/messages";
import { useLanguage } from "@/context/LanguageContext";

// List of Colorado Counties

export default function RegisterPage() {
  const router = useRouter();
  const { t, language } = useLanguage();
  const {
    user: signedInUser,
    profile,
    loading: authLoading,
    profileError,
    refreshProfile,
  } = useAuth();
  useEffect(() => {
    if (!authLoading && profile) router.replace("/");
  }, [authLoading, profile, router]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [county, setCounty] = useState("");
  const [foodBankId, setFoodBankId] = useState("");
  const [adults, setAdults] = useState(1);
  const [children, setChildren] = useState(0);
  const [seniors, setSeniors] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    // A cleared count field parses to NaN; catch it here with a specific message
    // instead of submitting and getting a generic invalid-input error.
    const counts = [adults, children, seniors];
    if (counts.some((n) => !Number.isInteger(n) || n < 0 || n > 100)) {
      setError(t("register.invalidHouseholdCount"));
      return;
    }
    if (adults + children + seniors === 0) {
      setError(t("register.emptyHousehold"));
      return;
    }
    setLoading(true);

    try {
      const user =
        auth.currentUser ??
        (await createUserWithEmailAndPassword(auth, email, password)).user;
      // 2. Update profile
      await updateProfile(user, { displayName: `${firstName} ${lastName}` });

      await api("/api/finalize-registration", {
        firstName,
        lastName,
        address,
        phone,
        county,
        foodBankId,
        familySize: { adults, children, seniors },
      });
      await refreshProfile();
      router.push("/");
    } catch (err: unknown) {
      const code =
        typeof err === "object" && err && "code" in err ? String(err.code) : "";
      setError(
        code === "auth/email-already-in-use"
          ? t("register.duplicateEmail")
          : code === "auth/invalid-email"
            ? t("register.invalidEmail")
            : code === "auth/weak-password"
              ? t("register.weakPassword")
              : message(
                  language,
                  err instanceof Error ? err.message : "serverError",
                ),
      );
    }
    setLoading(false);
  };

  if (authLoading)
    return <p className="text-center text-muted">{t("common.loading")}</p>;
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
  return (
    <div className="page-medium">
      <div className="card">
        <h1 className="card-title mb-lg">{t("register.title")}</h1>
        {error && (
          <p className="notice notice-error mb-md" role="alert">
            {error}
          </p>
        )}
        {signedInUser && (
          <p className="notice mb-md" role="status">
            {t("fix.recovery")}
          </p>
        )}
        <form onSubmit={handleRegister} className="flex flex-col gap-md">
          <div className="flex gap-md">
            <div className="flex-1">
              <label className="label">{t("register.firstName")}</label>
              <input
                type="text"
                className="input"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                required
              />
            </div>
            <div className="flex-1">
              <label className="label">{t("register.lastName")}</label>
              <input
                type="text"
                className="input"
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                required
              />
            </div>
          </div>

          {!signedInUser && (
            <>
              <div>
                <label className="label">{t("common.email")}</label>
                <input
                  type="email"
                  className="input"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
              <div>
                <label className="label">{t("common.password")}</label>
                <input
                  type="password"
                  className="input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
            </>
          )}
          <div>
            <label className="label">{t("register.address")}</label>
            <input
              type="text"
              className="input"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="label">{t("register.phone")}</label>
            <input
              type="tel"
              className="input"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
            />
          </div>

          <div>
            <label className="label">{t("register.county")}</label>
            <select
              className="input"
              value={county}
              onChange={(e) => setCounty(e.target.value)}
              required
            >
              <option value="">{t("register.selectCounty")}</option>
              {COLORADO_COUNTIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">
              {t("register.foodBankId")}{" "}
              <span className="text-muted font-normal">
                {t("register.optional")}
              </span>
            </label>
            <input
              type="text"
              className="input"
              value={foodBankId}
              onChange={(e) => setFoodBankId(e.target.value)}
              placeholder={t("register.foodBankIdPlaceholder")}
            />
            <p className="text-xs text-muted mt-xs">
              {t("register.foodBankIdHelp")}
            </p>
          </div>

          <div className="flex gap-md">
            <div className="flex-1">
              <label className="label">{t("register.adults")}</label>
              <input
                type="number"
                min="0"
                className="input"
                value={Number.isNaN(adults) ? "" : adults}
                onChange={(e) => setAdults(parseInt(e.target.value))}
                required
              />
            </div>
            <div className="flex-1">
              <label className="label">{t("register.children")}</label>
              <input
                type="number"
                min="0"
                className="input"
                value={Number.isNaN(children) ? "" : children}
                onChange={(e) => setChildren(parseInt(e.target.value))}
                required
              />
            </div>
            <div className="flex-1">
              <label className="label">{t("register.seniors")}</label>
              <input
                type="number"
                min="0"
                className="input"
                value={Number.isNaN(seniors) ? "" : seniors}
                onChange={(e) => setSeniors(parseInt(e.target.value))}
                required
              />
            </div>
          </div>

          <button
            type="submit"
            className="btn btn-primary btn-block mt-sm"
            disabled={loading}
          >
            {loading ? t("register.registering") : t("common.register")}
          </button>
        </form>
      </div>
      <p className="text-center mt-lg text-muted">
        {t("register.alreadyHaveAccount")}{" "}
        <Link href="/login" className="link">
          {t("register.loginHere")}
        </Link>
      </p>
    </div>
  );
}
