"use client";
import { useEffect, useState } from "react";
import { signInWithEmailAndPassword } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { pickupResponse } from "@/lib/pickup/client";
import styles from "./manage.module.css";

// The coordinator workspace is the Manage tab of the pickup station.
const WORKSPACE = "/pickup?coordinator=1";
// Guards against a forward/redirect loop if the session check and the workspace disagree.
const FORWARD_KEY = "frfs_pickup_forwarded_at";

function BrandMark() {
  return (
    <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#22634e" />
      <path
        d="M20 27V17m0 0c0-4 3-7 7-7 0 4-3 7-7 7Zm0 3c0-3.5-2.6-6-6-6 0 3.5 2.6 6 6 6Z"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M11 27h18l-2 5H13z"
        fill="#e5edba"
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function forwardedRecently() {
  try {
    return Date.now() - Number(sessionStorage.getItem(FORWARD_KEY) || 0) < 15000;
  } catch {
    return false;
  }
}
function openWorkspace() {
  try {
    sessionStorage.setItem(FORWARD_KEY, String(Date.now()));
  } catch {}
  window.location.replace(WORKSPACE);
}

export default function PickupManage() {
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [message, setMessage] = useState(""),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    // checking: confirming an existing session; opening: forwarding to the workspace.
    [stage, setStage] = useState<"checking" | "form" | "opening">("checking"),
    [signedOut, setSignedOut] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // After an explicit sign-out, confirm it and never forward automatically.
      if (
        new URLSearchParams(window.location.search).get("signedOut") === "1"
      ) {
        setSignedOut(true);
        setStage("form");
        return;
      }
      try {
        const response = await fetch("/api/pickup/session", {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (cancelled) return;
        if (response.ok) {
          if (forwardedRecently()) {
            setMessage(
              "Your coordinator access could not be confirmed. Sign in again to continue.",
            );
            setError(true);
            setStage("form");
            return;
          }
          setStage("opening");
          openWorkspace();
          return;
        }
        if (response.status !== 401) {
          // Surface setup problems (503) and access problems (403) instead of a blank form.
          await pickupResponse(response).catch((e: Error) => {
            setMessage(e.message);
            setError(true);
          });
        }
      } catch {
        // Offline or blocked: let the person try signing in.
      }
      if (!cancelled) setStage("form");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage("");
    setError(false);
    setSignedOut(false);
    try {
      const account = await signInWithEmailAndPassword(auth, email, password);
      const token = await account.user.getIdToken(true);
      const response = await fetch("/api/pickup/session", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "login" }),
      });
      const loginResult = await pickupResponse<{ ok: boolean }>(response);
      if (loginResult.ok !== true)
        throw new Error(
          "The server did not confirm sign-in. Check server status and retry.",
        );
      const session = await pickupResponse<{ owner: boolean }>(
        await fetch("/api/pickup/session", {
          cache: "no-store",
          credentials: "same-origin",
        }),
      );
      if (typeof session.owner !== "boolean")
        throw new Error(
          "The browser session could not be confirmed. Reload this production website and retry.",
        );
      setPassword("");
      setMessage("Signed in. Opening the coordinator workspace…");
      setStage("opening");
      openWorkspace();
    } catch (e) {
      const text = e instanceof Error ? e.message : "Could not sign in.";
      setMessage(
        /needs pickup coordinator access/.test(text)
          ? "This account doesn't have pickup coordinator access yet. Ask a pickup administrator to add you from Manage → Coordinators."
          : /auth\/(invalid-credential|wrong-password|user-not-found|invalid-email)/.test(
                text,
              )
            ? "That email and password don't match. Try again, or use “Forgot password?”."
            : /auth\/too-many-requests/.test(text)
              ? "Too many attempts. Wait a few minutes, or reset your password."
              : text,
      );
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.screen}>
      <header className={styles.band}>
        <div className={styles.brand}>
          <BrandMark />
          <div>
            <strong>Front Range Food Source</strong>
            <small>Pickup coordinators</small>
          </div>
        </div>
      </header>
      <section className={styles.card} aria-labelledby="signin-title">
        <h1 id="signin-title">Sign in to manage pickup</h1>
        <p className={styles.lede}>
          Set up this week&rsquo;s pickup, pair iPads and phones, and manage
          coordinators. Use your Front Range Food Source account.
        </p>
        {signedOut && (
          <p className={styles.notice} role="status">
            You&rsquo;re signed out of coordinator tools.
          </p>
        )}
        {stage === "checking" ? (
          <p className={styles.opening}>
            <span className={styles.spinner} aria-hidden="true" /> Checking
            your sign-in…
          </p>
        ) : (
          <form onSubmit={login} className={styles.form}>
            <div className={styles.field}>
              <label htmlFor="pickup-email">Email</label>
              <input
                id="pickup-email"
                type="email"
                autoComplete="username"
                required
                value={email}
                disabled={stage === "opening"}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="pickup-password">Password</label>
                <a href="/forgot-password">Forgot password?</a>
              </div>
              <input
                id="pickup-password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                disabled={stage === "opening"}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            <p
              role="status"
              aria-live="polite"
              className={`${styles.status} ${error ? styles.error : ""}`}
            >
              {message}
            </p>
            <button
              className={styles.primary}
              disabled={busy || stage === "opening"}
            >
              {stage === "opening"
                ? "Opening workspace…"
                : busy
                  ? "Signing in…"
                  : "Sign in"}
            </button>
          </form>
        )}
      </section>
      <footer className={styles.footer}>
        <p>
          Volunteers don&rsquo;t sign in &mdash; they use{" "}
          <a href="/pickup">/pickup</a> on a paired iPad or phone.
        </p>
        <p>
          <a href="/api/pickup/health" target="_blank" rel="noreferrer">
            Server status
          </a>
        </p>
      </footer>
    </div>
  );
}
