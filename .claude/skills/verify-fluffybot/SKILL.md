---
name: verify-fluffybot
description: "Verify FluffyBot server and conversation changes against an isolated fake-engine instance before claiming they work."
---

# Verify FluffyBot

Follow the canonical instructions in `docs/verification/README.md`. Use its
shared control tool; do not improvise raw API calls or drive the user's live
FluffyBot instance. The canonical feature map currently covers only the
server flows that tool can prove.
