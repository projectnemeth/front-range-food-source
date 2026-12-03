import { z } from "zod";
import type { UserIdentifier, UserRecord } from "firebase-admin/auth";
import { adminAuth, adminDb } from "../firebase-admin";
import type { Actor } from "./auth";
import { PickupError } from "./model";

// Pickup access management. Only application administrators (owners) may list, add or
// remove coordinators; access is still re-checked on every coordinator request.
export function requireOwner(who: Actor) {
  if (!who.owner)
    throw new PickupError(
      403,
      "Only an application administrator can manage coordinator access.",
    );
}

export interface Person {
  uid: string;
  email: string | null;
  name: string | null;
  grantedAt?: string | null;
}

async function people(uids: string[]) {
  const found = new Map<string, UserRecord>();
  for (let i = 0; i < uids.length; i += 100) {
    const batch: UserIdentifier[] = uids
      .slice(i, i + 100)
      .map((uid) => ({ uid }));
    (await adminAuth.getUsers(batch)).users.forEach((u) =>
      found.set(u.uid, u),
    );
  }
  return (uid: string): Person => {
    const u = found.get(uid);
    return { uid, email: u?.email || null, name: u?.displayName || null };
  };
}

export async function listCoordinators() {
  const [admins, grants] = await Promise.all([
    adminDb.collection("users").where("role", "==", "ADMIN").get(),
    adminDb.collection("pickupCoordinators").where("active", "==", true).get(),
  ]);
  const adminIds = new Set(admins.docs.map((d) => d.id));
  const grantIds = grants.docs.map((d) => d.id).filter((id) => !adminIds.has(id));
  const lookup = await people([...adminIds, ...grantIds]);
  const byEmail = (a: Person, b: Person) =>
    (a.email || "~").localeCompare(b.email || "~");
  return {
    administrators: [...adminIds].map(lookup).sort(byEmail),
    coordinators: grants.docs
      .filter((d) => !adminIds.has(d.id))
      .map((d) => ({
        ...lookup(d.id),
        grantedAt: (d.data().grantedAt as string) || null,
      }))
      .sort(byEmail),
  };
}

// Firebase's own "reset your password" email doubles as the invitation to set one.
async function sendSetPasswordEmail(email: string) {
  const key = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!key) return false;
  const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const base = host
    ? `http://${host}/identitytoolkit.googleapis.com`
    : "https://identitytoolkit.googleapis.com";
  try {
    const response = await fetch(
      `${base}/v1/accounts:sendOobCode?key=${encodeURIComponent(key)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestType: "PASSWORD_RESET", email }),
        signal: AbortSignal.timeout(10000),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function grantCoordinator(input: unknown, who: Actor) {
  requireOwner(who);
  const email = z
    .object({ email: z.string().trim().toLowerCase().email().max(254) })
    .strict()
    .parse(input).email;
  let account: UserRecord,
    created = false;
  try {
    account = await adminAuth.getUserByEmail(email);
  } catch (error) {
    if ((error as { code?: string }).code !== "auth/user-not-found")
      throw error;
    account = await adminAuth.createUser({ email, emailVerified: false });
    created = true;
  }
  if (account.disabled)
    throw new PickupError(
      409,
      "That account is disabled. Re-enable it in Firebase before granting access.",
    );
  const role = (await adminDb.doc(`users/${account.uid}`).get()).data()?.role;
  if (role === "ADMIN")
    return {
      created: false,
      emailSent: false,
      message: `${email} is an administrator and already has pickup access.`,
    };
  await adminDb.doc(`pickupCoordinators/${account.uid}`).set({
    active: true,
    grantedBy: who.id,
    grantedAt: new Date().toISOString(),
  });
  if (!created)
    return {
      created,
      emailSent: false,
      message: `${email} can now sign in at /pickup/manage with their existing password.`,
    };
  if (await sendSetPasswordEmail(email))
    return {
      created,
      emailSent: true,
      message: `Account created for ${email}. Firebase emailed them a link to choose a password; after that they sign in at /pickup/manage.`,
    };
  // Email delivery failed (for example a referrer-restricted API key). Access is granted
  // either way; give the administrator a link to send. Only for an account created just now.
  let setPasswordLink: string | null = null;
  try {
    setPasswordLink = await adminAuth.generatePasswordResetLink(email);
  } catch {}
  return {
    created,
    emailSent: false,
    setPasswordLink,
    message: setPasswordLink
      ? `Account created for ${email}, but the email could not be sent. Send them this link to choose a password; then they sign in at /pickup/manage.`
      : `Account created for ${email}, but the email could not be sent. Ask them to use “Forgot password?” at /pickup/manage.`,
  };
}

export async function revokeCoordinator(input: unknown, who: Actor) {
  requireOwner(who);
  const uid = z
    .object({ uid: z.string().min(1).max(128) })
    .strict()
    .parse(input).uid;
  if ((await adminDb.doc(`users/${uid}`).get()).data()?.role === "ADMIN")
    throw new PickupError(
      409,
      "Administrators always have pickup access. Change their application role instead.",
    );
  await adminDb
    .doc(`pickupCoordinators/${uid}`)
    .set(
      { active: false, revokedBy: who.id, revokedAt: new Date().toISOString() },
      { merge: true },
    );
  return { message: "Coordinator access removed." };
}
