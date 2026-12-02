import type { Env } from "./types";

// Bound privileged use to the original sign-in, not the sliding expiresAt.
const CLIENT_ADMIN_MAX_AGE_MS = 15 * 60 * 1000;

export async function canManageOAuthClients(
  env: Pick<Env, "AUTH_DB">,
  user?: { id: string },
  session?: { userId: string; createdAt: Date; expiresAt: Date },
  now = Date.now()
): Promise<boolean> {
  if (!user?.id || !session || session.userId !== user.id) return false;
  const createdAt = session.createdAt.getTime();
  const expiresAt = session.expiresAt.getTime();
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(createdAt) ||
    !Number.isFinite(expiresAt) ||
    createdAt > now ||
    now - createdAt >= CLIENT_ADMIN_MAX_AGE_MS ||
    expiresAt <= now
  ) {
    return false;
  }

  // Read the grant from the primary on every privileged request.
  const grant = await env.AUTH_DB.prepare(
    "SELECT 1 FROM oauthAdminGrant WHERE userId = ?"
  )
    .bind(user.id)
    .first();
  return grant !== null;
}
