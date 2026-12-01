import { bindings, type CloudflareConfig } from "cf/config";
import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

export default {
  worker: {
    "name": "howdy",
    "compatibilityDate": "2026-11-23",
    entrypoint,
    env: {
      DB: bindings.d1({ name: "howdy-auth" }),
      MEDIA: bindings.r2({ name: "howdy-media" }),
      TWILIO_ACCOUNT_SID: bindings.secret(),
      TWILIO_AUTH_TOKEN: bindings.secret(),
      TWILIO_VERIFY_SERVICE_SID: bindings.secret(),
      PHONE_INDEX_SECRET: bindings.secret(),
    },
    "observability": {
      "enabled": true,
      "traces": { "enabled": true },
    },
    "assets": {
      "notFoundHandling": "single-page-application",
      "runWorkerFirst": ["/api/*"],
    },
    "domains": ["howdy.makelifeeasy.co.in"]
  }
} satisfies CloudflareConfig;
