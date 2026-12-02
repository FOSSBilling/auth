import { bindings, defineConfig, triggers } from "cf/config";

const productionUrl = "https://auth.fossbilling.net";
const previewDomain = "auth.fossbilling.foo";
const productionDatabase = {
  name: "auth",
  id: "43ce5ec3-5ddd-429b-b9e8-550a80d0edf9"
};
const previewDatabase = {
  name: "auth-preview",
  id: "f5e7f6aa-93b8-4116-afeb-6d60e3758f2f"
};

export default defineConfig(({ isPreview, mode }) => ({
  worker: {
    name: "auth",
    compatibilityDate: "2026-11-24",
    entrypoint: "src/index.ts",
    workersDev: false,
    previewUrls: false,
    observability: {
      ...(isPreview && { enabled: true }),
      redactQueryString: true,
      logs: {
        enabled: true,
        invocationLogs: true
      },
      traces: {
        enabled: true
      },
      issues: {
        enabled: true
      }
    },
    // Preview uploads from Build Output don't support `triggers`, so the cron
    // is only attached to non-preview (production) uploads.
    triggers: isPreview
      ? []
      : [triggers.scheduled({ schedule: "*/10 * * * *" })],
    domains: [
      "auth.fossbilling.net",
      {
        hostname: previewDomain,
        production: false,
        previews: true
      }
    ],
    env: {
      NODE_ENV: bindings.text("production"),
      GITHUB_ORGS_MAX_AGE_SECONDS: bindings.text("86400"),
      AUTH_DB: bindings.d1(isPreview ? previewDatabase : productionDatabase),
      // Previews resolve their issuer from their own hostname.
      PREVIEW_DOMAIN: isPreview ? bindings.text(previewDomain) : undefined,
      BETTER_AUTH_URL: isPreview ? undefined : bindings.text(productionUrl),
      // The Vite plugin loads .dev.vars values for declared secret bindings.
      ...(!isPreview &&
        mode === "development" && {
          BETTER_AUTH_URL: bindings.secret(),
          BETTER_AUTH_SECRET: bindings.secret(),
          GITHUB_CLIENT_ID: bindings.secret(),
          GITHUB_CLIENT_SECRET: bindings.secret(),
          GITHUB_ORGS_MAX_AGE_SECONDS: bindings.secret(),
          ADMIN_USER_IDS: bindings.secret(),
          EXTENSIONS_PREVIEW_CLIENT_ID: bindings.secret()
        })
    }
  }
}));
