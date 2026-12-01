# Howdy

A responsive messaging-app starter built with React, TypeScript, and Vite. It includes a phone sign-in/verification flow, sample conversations, searchable chat/contact lists, message composition, and individual or group video-call entry points.

## Run locally

```sh
npm install
npm run dev
```

Choose a country calling code (India `+91` is selected by default), enter a possible phone number, then enter the demo verification code `123456`.

## Deploy to Cloudflare

```sh
npm run deploy
```

The Worker is configured for `https://howdy.makelifeeasy.co.in`.

## Starter limitations

Authentication is a local demo flow; it does not send SMS or create persistent accounts. Conversations are sample data held in browser memory and are not end-to-end encrypted. Call controls are interface placeholders and do not connect audio or video. Do not use this starter for private or sensitive communication. A production app will need a real account service, an E2EE protocol and homeserver, and a real-time calling provider.

## Checks

```sh
npm run lint
npm run build
```
