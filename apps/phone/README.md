# Dotbox phone

A dark, lightweight Expo app for chatting with Dotbox bots and opening their cloud computers. It runs in Expo Go and does not need a development build or native code.

## Prerequisites

- Node.js and npm.
- Expo Go using Expo SDK 54 on an iPhone or Android phone.
- A reachable Dotbox server with an HTTPS address.
- The phone and development machine on the same network while running the Expo development server.

This directory is intentionally outside the root pnpm workspace and has its own `package-lock.json` and `node_modules`.

## Run

```sh
cd apps/phone
npm install
npx expo start
```

Open Expo Go:

- **iPhone:** scan the terminal's QR code with the iOS Camera app.
- **Android:** scan the QR code from Expo Go.

TypeScript validation:

```sh
npx tsc --noEmit
```

## Sign in

1. Enter the Dotbox server address, for example `https://ct-xxxx-web.caas-us1.gmicloud.ai`. A pasted pairing link is also accepted; the app extracts its server and code.
2. Choose **GMI key** when the server advertises GMI sign-in, or choose **Pairing code**.
3. Enter the key/code, or tap **Scan QR** and scan the pairing QR from the Dotbox desktop app.

The session token is saved in AsyncStorage and reused on the next launch. Use **Sign out** on the bot list to remove it. Pairing codes expire after five minutes and are single-use. Server pairing and rate-limit errors are shown verbatim.

Open a bot to chat, respond to approval/question cards, or load older messages. Tap **Computer** in a chat for its live noVNC desktop. That view requires an admin-capable sign-in; other sessions receive an explanatory error.

## Server API used

All JSON API calls use `content-type: application/json`. Authenticated calls add `Authorization: Bearer <token>`.

| Purpose | Method and endpoint |
| --- | --- |
| Discover server name and sign-in capabilities | `GET /.well-known/openmausbot/environment` |
| Exchange a GMI key for a pairing code | `POST /api/auth/gmi` with `{key}` |
| Pair this phone | `POST /api/auth/pair` with `{code, label: "Dotbox phone", attemptId}` |
| Load bots and recent messages | `GET /api/bots?messages=50` |
| Select a bot thread and load its first page | `POST /api/bots/:botId/tasks/:threadId?messages=50` with `{}` |
| Load older messages | `GET /api/threads/:threadId/messages?limit=50&before=<oldestMessageId>` |
| Send an idempotent message | `POST /api/bots/:botId/messages` with `{text, threadId, sendId}` |
| Respond to a permission or question card | `POST /api/threads/:threadId/respond` with `{requestId, behavior, message?, always: false, rememberCommand: false, dismiss: false}` |
| Receive realtime updates | `GET /api/events?screens=off` (SSE, with `Last-Event-ID` when reconnecting) |
| Create a single-use admin pairing code for live view | `POST /api/auth/pairing` with `{label: "Phone live view", scopes: ["admin"]}` |
| Set the live-view admin cookie in the WebView | `POST /api/auth/pair` from the server-origin WebView with `{code, cookie: true, label: "Phone live view"}` |
| Show the live cloud computer | `GET /desktop-viewer#target=cloud/<botId>&threadId=<threadId>` in the WebView |

The app refetches its bot snapshot when an SSE hello says the stream was not resumed. Message sends reuse the same `sendId` only when retrying unchanged text.
