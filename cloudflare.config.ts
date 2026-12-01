import type { CloudflareConfig } from "cf/config";

export default {
  worker: {
    "name": "howdy",
    "compatibilityDate": "2026-11-23",
    "observability": {
      "enabled": true
    },
    "assets": {
      "notFoundHandling": "single-page-application"
    },
    "domains": ["howdy.makelifeeasy.co.in"]
  }
} satisfies CloudflareConfig;
