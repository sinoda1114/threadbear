# Runner protocol: Messages

Part of the runner protocol. [docs/protocol.md](../protocol.md) has the rules for all of it and which file each section is in.

## Splitting a queued message

`threads.splitQueued { threadId, turnId }` moves one ordinary user message out
of a thread's queue and starts it as a thread of its own. The new thread takes
the message's words and pictures, and the source thread's folder, login, model,
effort and access. It starts at once, so the two pieces of work run in parallel.
The source thread's running turn and the rest of its queue are left alone.

Only a plainly written user message can move: automatic, schedule, edit, review,
helper and card-answer traffic keeps the order it was sent in, as does a message
written by another thread. A missing or already started `turnId` is refused
with invalid params, changing nothing. The request is the user's click in the
desktop app, not a thread's own call at any access.

The answer is `threads.create`'s: `{ thread, turnId }` for the new thread. The
source thread gets a `system.note` linking to it; the new thread gets one
linking back and saying the message had been queued. Both notes carry the
`split` flag so the runner's sync includes them for the phone, the website and
other Macs — their note views are plain text, so the markdown links go up as
their label ("its own thread", the source's title) — and clients that don't
know the request still see both notes and the new thread.
