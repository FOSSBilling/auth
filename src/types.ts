import type { session, user } from "./db/schema";

export type Env = {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_SECRETS?: string;
  BETTER_AUTH_URL?: string;
  PREVIEW_DOMAIN?: string;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_ORGS_MAX_AGE_SECONDS?: string;
  ADMIN_USER_IDS?: string;
  EXTENSIONS_PREVIEW_CLIENT_ID?: string;
};

export type AppSession = {
  session: Pick<typeof session.$inferSelect, "id" | "userId" | "expiresAt">;
  user: Pick<
    typeof user.$inferSelect,
    | "id"
    | "name"
    | "email"
    | "emailVerified"
    | "image"
    | "githubLogin"
    | "githubOrgs"
    | "githubOrgsVerifiedAt"
  >;
};
