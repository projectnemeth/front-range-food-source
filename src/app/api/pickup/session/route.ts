import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { adminAuth } from "@/lib/firebase-admin";
import { identity, json } from "@/lib/server/http";
import {
  sameOrigin,
  enabled,
  coordinatorRole,
  coordinator,
  coordinatorCookie,
  cookieOptions,
} from "@/lib/pickup/auth";
import { pickupFailure } from "@/lib/pickup/api";
import { PickupError } from "@/lib/pickup/model";
export const runtime = "nodejs";
export async function POST(request: NextRequest) {
  try {
    enabled();
    sameOrigin(request);
    const body = z
      .object({
        action: z.enum(["login", "logout"]),
      })
      .strict()
      .parse(await json(request));
    if (body.action === "logout") {
      const response = NextResponse.json({ ok: true });
      response.cookies.set(coordinatorCookie(), "", {
        ...cookieOptions,
        maxAge: 0,
      });
      return response;
    }
    const token = await identity(request);
    await coordinatorRole(token.uid, token);
    // Session-cookie exchange requires a recent interactive login.
    if (Date.now() / 1000 - token.auth_time > 300)
      throw new PickupError(401, "Sign in again to open coordinator controls.");
    const duration = 5 * 86400000,
      session = await adminAuth.createSessionCookie(
        request.headers.get("authorization")!.slice(7),
        { expiresIn: duration },
      );
    const response = NextResponse.json({ ok: true });
    response.cookies.set(coordinatorCookie(), session, {
      ...cookieOptions,
      maxAge: duration / 1000,
    });
    return response;
  } catch (e) {
    return pickupFailure(e);
  }
}
export async function GET(request: NextRequest) {
  try {
    enabled();
    const who = await coordinator(request);
    return NextResponse.json(
      { owner: who.owner || false, email: who.email || null },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return pickupFailure(e);
  }
}
