"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { onAuthStateChanged, signOut, User } from "firebase/auth";
import { auth } from "@/lib/firebase";
import type { UserProfile } from "@/lib/schemas";
interface AuthState {
  user: User | null;
  profile: UserProfile | null;
  loading: boolean;
  profileError: boolean;
}
interface AuthContextType extends AuthState {
  refreshProfile: () => Promise<void>;
}
// Firebase client errors meaning the account's session has ended for good.
const SESSION_ENDED = new Set([
  "auth/user-token-expired",
  "auth/user-disabled",
  "auth/user-not-found",
  "auth/invalid-user-token",
]);
const AuthContext = createContext<AuthContextType>({
  user: null,
  profile: null,
  loading: true,
  profileError: false,
  refreshProfile: async () => {},
});
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null,
    profile: null,
    loading: true,
    profileError: false,
  });
  const version = useRef(0);
  const load = useCallback(async (user: User | null) => {
    const request = ++version.current;
    setState({ user, profile: null, loading: !!user, profileError: false });
    if (!user) return;
    try {
      const fetchProfile = (token: string) =>
        fetch("/api/profile", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
      let response = await fetchProfile(await user.getIdToken());
      if (response.status === 401) {
        // The server rejects revoked tokens (after a password reset, say), while the
        // browser keeps its cached token for up to an hour. Refresh once. Sign out only
        // on a definite answer that the session is gone, so the person can sign in again
        // instead of being stuck on an error that "Retry" cannot clear; a network or
        // service problem keeps the Retry screen.
        let revoked = false,
          fresh: string | null = null;
        try {
          fresh = await user.getIdToken(true);
        } catch (error) {
          revoked = SESSION_ENDED.has((error as { code?: string }).code ?? "");
        }
        if (fresh) {
          response = await fetchProfile(fresh);
          if (response.status === 401)
            revoked =
              (
                await response
                  .clone()
                  .json()
                  .catch(() => ({}))
              )?.error === "sessionRevoked";
        }
        if (revoked) {
          if (request === version.current) await signOut(auth).catch(() => {});
          return;
        }
      }
      if (!response.ok && response.status !== 404)
        throw new Error("profileError");
      const profile = response.ok
        ? ((await response.json()) as UserProfile)
        : null;
      if (request === version.current && auth.currentUser?.uid === user.uid)
        setState({ user, profile, loading: false, profileError: false });
    } catch {
      if (request === version.current)
        setState({ user, profile: null, loading: false, profileError: true });
    }
  }, []);
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (active) void load(user);
    });
    const counter = version;
    return () => {
      active = false;
      ++counter.current;
      unsubscribe();
    };
  }, [load]);
  const refreshProfile = useCallback(() => load(auth.currentUser), [load]);
  return (
    <AuthContext.Provider value={{ ...state, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
}
export const useAuth = () => useContext(AuthContext);
