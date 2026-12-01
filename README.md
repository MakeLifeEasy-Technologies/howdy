# Howdy

Howdy is a messaging app in development, built with React, TypeScript, Vite, and Cloudflare Workers.

## Run locally

```sh
npm install
npm run dev
```

The local app shell can run without secrets. Sign-in requires a valid Cloudflare Access JWT, which is supplied when the hostname is protected by the configured Access application.

## Company sign-in

The Worker verifies `cf-access-jwt-assertion` against the Cloudflare Access issuer and audience configured in `wrangler.jsonc`, then permits only `@makelifeeasy.co.in` identities with an active, verified mailbox in the Mail app's D1 directory. The Howdy hostname must be included in the Access application that uses those values. Configure that application's policy to require MFA; the active mailbox check enforces the employee invitation/provisioning gate.

Howdy creates a D1 user record on the first valid Access sign-in. Existing user, conversation, message, and legacy session records are preserved; the current Worker no longer accepts phone sessions.

The Access issuer and audience are public identifiers, not secrets. Do not put credentials or private keys in `wrangler.jsonc`.

## Messaging data and media

The D1 migrations define email-linked accounts plus the messaging data model: devices and public key packages, conversations and memberships, ciphertext messages and device envelopes, delivery/read receipts, encrypted attachment metadata, blocks, and fields for sealed push subscriptions. Conversations refer to opaque user IDs.

The Worker declares a private R2 binding named `MEDIA` for encrypted media objects. D1 stores metadata and a SHA-256 digest; the object bytes belong in R2. The browser must encrypt messages and media before sending them. Cloudflare's encryption at rest does not replace end-to-end encryption.

The Worker now provides authenticated endpoints for direct/group conversation creation, public device-key registration and discovery, and paginated ciphertext/envelope storage and retrieval. Message bodies are accepted only as base64url ciphertext; the server does not encrypt or decrypt them.

The browser E2EE protocol and key lifecycle, real-time delivery, authorized R2 upload/download flows, and call signaling/media are still not implemented. Device registration currently stores public-key strings but does not establish or verify a cryptographic identity. Do not treat the current application as a usable or production-secure encrypted messenger.

Available API routes:

- `GET /api/conversations` lists the signed-in user's conversations.
- `POST /api/conversations/direct` starts a direct conversation using a company email address whose user has already signed in.
- `POST /api/conversations/group` creates a group from existing user IDs.
- `GET|POST /api/devices` lists or registers the signed-in user's public device keys.
- `GET /api/conversations/:id/devices` lists active public keys for conversation members.
- `GET|POST /api/conversations/:id/messages` reads or stores encrypted message records. Sending requires an envelope for every active device in the conversation.

`src/encrypted-history.ts` provides an account/device/conversation-scoped IndexedDB cache for ciphertext message records, with explicit conversation/account clearing. It does not store plaintext or keys, and is not yet connected to the UI or sync flow. Larger encrypted media may use OPFS; that is not implemented. D1 remains the intended sync/history source and R2 the encrypted media store.

Apply the SQL migrations to the configured D1 database before using authentication:

```sh
npx wrangler d1 migrations apply howdy-auth --local
```

For production, explicitly target the remote database only after confirming the account and database:

```sh
npx wrangler d1 migrations apply howdy-auth --remote
```

## Deploy

```sh
npm run deploy
```

The Worker serves the app at `https://howdy.makelifeeasy.co.in`. Before deploying, add this hostname to the Access application matching the configured issuer/audience and verify its employee allowlist and MFA policy.
The deployment command builds the Vite Worker output and deploys it with Wrangler.

## Current status

Cloudflare Access JWT validation, company-domain checks, and D1 email identities are implemented. The Access hostname/policy still needs account-side verification. Messaging APIs persist encrypted payloads, but the browser cannot yet create or decrypt them. End-to-end encryption, contact discovery, media sharing, and voice/video calls remain incomplete; do not use the app for private or sensitive communication.

## Checks

```sh
npm run lint
npm run build
```
