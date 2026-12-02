# Howdy

Howdy is a messaging app in development, built with React, TypeScript, Vite, and Cloudflare Workers.

## Run locally

```sh
npm install
npm run dev
```

The app shell can run without secrets. Sign-in requires the `OTP_SECRET` Worker secret and an active employee mailbox in the MakeLifeEasy Mail D1 directory. Direct-chat key recovery also requires the `MESSAGE_KEY_ESCROW_SECRET` Worker secret.

## Company sign-in

The Worker permits only `@makelifeeasy.co.in` identities with an active, verified mailbox in the Mail app's D1 directory. It places a six-digit, ten-minute sign-in code in that employee's MakeLifeEasy Mail inbox as a message from `info@makelifeeasy.co.in`. This is internal D1-backed mail delivery, not external SMTP. Codes are attempt-limited and rate-limited; successful verification creates a secure, HttpOnly session cookie.

For local Worker development, put both values in a root-level `.dev.vars` file beside
`wrangler.jsonc`:

```dotenv
OTP_SECRET="<local OTP signing secret>"
MESSAGE_KEY_ESCROW_SECRET="<at least 32 cryptographically random bytes>"
```

`.dev.vars*` is already ignored by Git; do not commit it. For production, configure these as
Worker secrets rather than Wrangler `vars`:

```sh
npx wrangler secret put OTP_SECRET
npx wrangler secret put MESSAGE_KEY_ESCROW_SECRET
```

Howdy creates a D1 user record on the first successful email-code sign-in. Existing user, conversation, message, and legacy session records are preserved; the Worker does not accept phone sessions or Cloudflare Access identities.

## Messaging data and media

The D1 migrations define email-linked accounts plus the messaging data model: devices and public key packages, conversations and memberships, ciphertext messages and device envelopes, delivery/read receipts, encrypted attachment metadata, blocks, and fields for sealed push subscriptions. Conversations refer to opaque user IDs.

The Worker declares a private R2 binding named `MEDIA` for encrypted media objects. D1 stores metadata and a SHA-256 digest; the object bytes belong in R2. Cloudflare's encryption at rest does not replace end-to-end encryption.

The Worker provides authenticated endpoints for direct/group conversation creation, public device-key registration and discovery, and paginated ciphertext/envelope storage and retrieval. Message bodies are accepted only as base64url ciphertext.

The basic company team room uses a Durable Object WebSocket and stores plaintext chat messages in D1. It is not end-to-end encrypted. The browser encrypts one-to-one text messages before upload, while a dedicated Worker secret encrypts the account's private identity key for automatic recovery after email sign-in. Because the Worker can recover that private key, direct chats are **not end-to-end encrypted** and Howdy can decrypt them. The protocol has not been independently audited, has no forward secrecy or verified contact keys, and is not suitable for highly sensitive messages. Legacy phrase-protected keys are not prompted for; an explicitly confirmed reset is required to replace one, and that makes old direct messages unreadable. Group encrypted messaging, authorized R2 upload/download flows, and call signaling/media are not implemented.

Signed-in employees can create a basic profile with a display name and short introduction, then search active, verified employee mailboxes. Employees who have not signed in to Howdy yet appear by email. A direct chat can be started with an employee account after that person has set up an encrypted device.

Available API routes:

- `POST /api/auth/request-code` sends a code to an active employee's MakeLifeEasy Mail inbox.
- `POST /api/auth/verify-code` validates the code and creates a session.
- `GET /api/me` returns the signed-in user from the session cookie.
- `GET /api/profile` returns the signed-in user's profile, if one exists.
- `PUT /api/profile` creates or updates the signed-in user's display name and introduction.
- `GET /api/profiles?q=<search>` searches other signed-in Howdy users by name, email, or introduction.
- `GET /api/key-backup` checks for a legacy phrase-protected backup; new backups are not accepted.
- `GET|POST /api/key-escrow` retrieves or stores the Worker-secret-encrypted private identity key for automatic recovery.
- `POST /api/encryption/reset` explicitly resets the signed-in user's encryption keys and revokes existing devices.
- `GET /api/logout` revokes the current session.
- `GET /api/chat/messages` loads the latest 100 shared team-room messages.
- `GET /api/chat/socket` upgrades an authenticated request to the team-room WebSocket.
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

The Worker serves the app at `https://howdy.makelifeeasy.co.in`. It uses its own email-code flow; Cloudflare Access is not required.
The deployment command builds the Vite Worker output and deploys it with Wrangler.

## Current status

Email OTP sign-in uses the internal MakeLifeEasy Mail inbox and a secure Howdy session. Users can create a basic profile and browse the employee directory. The shared team room supports real-time text chat, but messages are visible to the server and not end-to-end encrypted. One-to-one text messages are encrypted before upload, but keys are recoverable by the Worker, so direct chat is also not end-to-end encrypted. Group chat, media sharing, and voice/video calls remain incomplete.

## Checks

```sh
npm run lint
npm run build
```
