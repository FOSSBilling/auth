import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { betterAuth } from "better-auth/minimal";
import { memoryAdapter } from "better-auth/adapters/memory";
import { jwt } from "better-auth/plugins";
import { makeSignature } from "better-auth/crypto";
import { oauthProvider } from "@better-auth/oauth-provider";
import { canManageOAuthClients } from "../src/client-privileges.ts";

const now = Date.now();
const changedProfile = {
  id: "provisioned-id",
  email: "new@example.test",
  emailVerified: false
};
const user = {
  id: "provisioned-id",
  email: "admin@example.test",
  emailVerified: true
};
const session = {
  userId: user.id,
  createdAt: new Date(now),
  expiresAt: new Date(now + 86400000)
};

function grants(t: TestContext) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  sqlite.exec(
    readFileSync(
      new URL("../migrations/0018_oauth_admin_grants.sql", import.meta.url),
      "utf8"
    )
  );
  const AUTH_DB = {
    prepare(query: string) {
      return {
        bind(userId: string) {
          return {
            async first() {
              return sqlite.prepare(query).get(userId) ?? null;
            }
          };
        }
      };
    }
  } as unknown as D1Database;
  return {
    env: { AUTH_DB },
    grant(userId: string) {
      sqlite.prepare('INSERT INTO "user" (id) VALUES (?)').run(userId);
      sqlite.prepare("INSERT INTO oauthAdminGrant (userId) VALUES (?)").run(userId);
    },
    revoke(userId: string) {
      sqlite.prepare("DELETE FROM oauthAdminGrant WHERE userId = ?").run(userId);
    }
  };
}

test("immutable role survives profile changes without transferring with email", async (t) => {
  const { env, grant } = grants(t);
  assert.equal(await canManageOAuthClients(env, user, session, now), false);
  grant(user.id);
  assert.equal(await canManageOAuthClients(env, user, session, now), true);
  assert.equal(await canManageOAuthClients(env, changedProfile, session, now), true);
  const newHolder = { ...user, id: "reassigned-address-holder" };
  assert.equal(
    await canManageOAuthClients(
      env,
      newHolder,
      { ...session, userId: newHolder.id },
      now
    ),
    false
  );
  const differentCase = user.id.toUpperCase();
  assert.equal(
    await canManageOAuthClients(
      env,
      { ...user, id: differentCase },
      { ...session, userId: differentCase },
      now
    ),
    false
  );
});

test("privilege age is absolute and fails closed for invalid session state", async (t) => {
  const { env, grant } = grants(t);
  grant(user.id);
  assert.equal(await canManageOAuthClients(env, user, session, now + 899999), true);
  assert.equal(await canManageOAuthClients(env, user, session, now + 900000), false);
  assert.equal(
    await canManageOAuthClients(
      env,
      user,
      { ...session, expiresAt: new Date(now + 604800000) },
      now + 900000
    ),
    false
  );
  assert.equal(await canManageOAuthClients(env, undefined, session, now), false);
  assert.equal(await canManageOAuthClients(env, user, undefined, now), false);
  assert.equal(
    await canManageOAuthClients(env, user, { ...session, userId: "other-id" }, now),
    false
  );
  for (const createdAt of [new Date(NaN), new Date(now + 1)]) {
    assert.equal(
      await canManageOAuthClients(env, user, { ...session, createdAt }, now),
      false
    );
  }
  for (const expiresAt of [new Date(NaN), new Date(now)]) {
    assert.equal(
      await canManageOAuthClients(env, user, { ...session, expiresAt }, now),
      false
    );
  }
});

// Keep the endpoint fixture tied to the production hook, despite Node's inability
// to resolve the Worker's extensionless imports in auth.ts.
const source = readFileSync(new URL("../src/auth.ts", import.meta.url), "utf8");
assert.match(
  source,
  /clientPrivileges: \(\{ user, session \}\) =>\s*canManageOAuthClients\(env, user, session\)/
);

async function fixture(t: TestContext) {
  const secret = "test-only-secret-at-least-thirty-two-characters";
  const db: Record<string, Record<string, unknown>[]> = {
    user: [],
    account: [],
    session: [],
    verification: [],
    jwks: [],
    oauthClient: [],
    oauthConsent: [],
    oauthAccessToken: [],
    oauthRefreshToken: []
  };
  const { env, grant, revoke } = grants(t);
  const auth = betterAuth({
    baseURL: "https://auth.example.test",
    secret,
    database: memoryAdapter(db),
    logger: { disabled: true },
    plugins: [
      jwt(),
      oauthProvider({
        loginPage: "/sign-in",
        consentPage: "/consent",
        allowDynamicClientRegistration: false,
        allowUnauthenticatedClientRegistration: false,
        clientPrivileges: ({ user, session }) =>
          canManageOAuthClients(env, user, session)
      })
    ]
  });
  const context = await auth.$context;
  const owner = await context.internalAdapter.createUser(
    {
      name: "Owner",
      email: user.email,
      emailVerified: true
    },
    { method: "oauth", oauth: { providerId: "github" } }
  );
  const signedIn = await context.internalAdapter.createSession(owner.id);
  assert.ok(signedIn);
  const cookie =
    context.authCookies.sessionToken.name +
    "=" +
    encodeURIComponent(
      signedIn.token + "." + (await makeSignature(signedIn.token, secret))
    );
  const headers = new Headers({ cookie });
  return { auth, db, grant, revoke, owner, signedIn, headers };
}

test("managed-client endpoints honor D1 grants and revocation within the same session", async (t) => {
  const { auth, db, grant, revoke, owner, signedIn, headers } = await fixture(t);
  const create = () =>
    auth.api.createOAuthClient({
      headers,
      body: {
        client_name: "First party",
        redirect_uris: ["https://client.example.test/callback"]
      }
    });
  await assert.rejects(create, { status: "UNAUTHORIZED" });
  assert.equal(db.oauthClient.length, 0);
  grant(owner.id);
  const client = await create();
  assert.ok(client.client_id);
  assert.equal(db.oauthClient.length, 1);
  assert.ok(
    await auth.api.getSession({ headers }),
    "ordinary session remains usable"
  );
  // Model sliding renewal: extend expiry/update time, keep original sign-in.
  const row = db.session.find((r) => r.id === signedIn.id)!;
  row.createdAt = new Date(Date.now() - 900001);
  row.updatedAt = new Date();
  row.expiresAt = new Date(Date.now() + 604800000);
  await assert.rejects(create, { status: "UNAUTHORIZED" });
  assert.ok(
    await auth.api.getSession({ headers }),
    "stale privilege does not disable ordinary account use"
  );
  row.createdAt = new Date();
  revoke(owner.id);
  await assert.rejects(create, { status: "UNAUTHORIZED" });
  await assert.rejects(
    () =>
      auth.api.getOAuthClient({
        headers,
        query: { client_id: client.client_id }
      }),
    { status: "UNAUTHORIZED" }
  );
  await assert.rejects(() => auth.api.getOAuthClients({ headers }), {
    status: "UNAUTHORIZED"
  });
  await assert.rejects(
    () =>
      auth.api.updateOAuthClient({
        headers,
        body: {
          client_id: client.client_id,
          update: { client_name: "Changed" }
        }
      }),
    { status: "UNAUTHORIZED" }
  );
  await assert.rejects(
    () =>
      auth.api.rotateClientSecret({
        headers,
        body: { client_id: client.client_id }
      }),
    { status: "UNAUTHORIZED" }
  );
  await assert.rejects(
    () =>
      auth.api.deleteOAuthClient({
        headers,
        body: { client_id: client.client_id }
      }),
    { status: "UNAUTHORIZED" }
  );
  assert.equal(
    db.oauthClient.length,
    1,
    "denied requests do not persist clients"
  );
});
