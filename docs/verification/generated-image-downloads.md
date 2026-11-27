# Generated image attachments: message-scoped downloads

The server puts engine-generated images in `Message.attachments`, including
late patches onto a text reply and replies with no text. A client shows them by
asking the message file endpoint for the exact image listed on the stored bot
message.

That grant is restricted to the private attachment directory and to image
files; it does not grant arbitrary workspace reads. Existing Markdown and
user-upload authorization still applies to their respective requests.

This verification covers structured `Message.attachments`, not arbitrary
Markdown image syntax or remote image URLs.

## Isolation and regressions

No paired computer, live account, or user conversation is used. The real HTTP
regressions in `server/index.test.ts` use its disposable home and server. They
prove the download of an image-only attachment, and reject another message or
path, a path outside the private attachment directory, and a non-image file.
The targeted run also checks existing file and image previews.

They test server authorization only. They do not drive a phone or the desktop
renderer.

## Commands

From the repository root, with Node 24:

```sh
pnpm exec vitest run server/index.test.ts -t 'structured generated image|downloads only a file|downloads an image|streams an authorized|shared in a user|user attachment|preview'
pnpm typecheck
```
