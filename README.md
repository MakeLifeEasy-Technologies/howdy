# Howdy

Howdy is a messaging app in development, built with React, TypeScript, Vite, and Cloudflare Workers.

## Run locally

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev
```

The local secrets file contains placeholders only. Phone sign-in will not work until valid Twilio Verify credentials are configured. Never commit real secrets.

## Phone authentication

The Worker sends and checks SMS verification codes with Twilio Verify. After verification, it stores a user record and an HTTP-only session in D1. Phone numbers are indexed using an HMAC hash rather than stored in plaintext.
Configure Twilio Verify rate limits and destination-country permissions before production to reduce OTP abuse and unexpected delivery costs.

Required Worker secrets:

- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_VERIFY_SERVICE_SID`
- `PHONE_INDEX_SECRET` (at least 32 characters; keep it stable to preserve account lookup)

## Messaging data and media

The D1 migrations define accounts and sessions plus the messaging data model: devices and public key packages, conversations and memberships, ciphertext messages and device envelopes, delivery/read receipts, encrypted attachment metadata, blocks, and fields for sealed push subscriptions. Phone numbers are not used as conversation identifiers; conversations refer to opaque user IDs.

The Worker declares a private R2 binding named `MEDIA` for encrypted media objects. D1 stores metadata and a SHA-256 digest; the object bytes belong in R2. The browser must encrypt messages and media before sending them. Cloudflare's encryption at rest does not replace end-to-end encryption.

These are storage foundations only. Message APIs, browser E2EE/key lifecycle, and authorized R2 upload/download flows are not implemented yet. Do not treat the current application as an encrypted messenger.

Apply the SQL migration to the configured D1 database before using authentication:

```sh
cf d1 migrations apply <database-id> --dir migrations
```

Use the database ID reported by Cloudflare. Do not apply a migration to production until the target environment is confirmed.

## Deploy

```sh
npm run deploy
```

The Worker serves the app at `https://howdy.makelifeeasy.co.in`. Configure the D1 database and Worker secrets in Cloudflare before enabling phone sign-in in production.

## Current status

The app no longer includes seeded conversations or a fake OTP. Real phone verification is implemented but requires Twilio credentials and the D1 migration. Messaging, end-to-end encryption, contact discovery, media sharing, and voice/video calls are not implemented yet; do not use the app for private or sensitive communication.

## Checks

```sh
npm run lint
npm run build
```
