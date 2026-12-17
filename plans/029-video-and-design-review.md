# 029. Video and design review

**Goal:** a person or a bot opens a video or an image, pins notes to a timestamp or a spot, moves through versions, and approves or asks for changes. Bots read the notes and publish the fix as the next version.

## What exists today

- Files are `artifact` rows (`packages/db/src/schema/artifacts.ts:35`). Content is stored by hash on disk (`apps/server/src/modules/artifacts/storage.ts`). Range streaming and the CSP sandbox are in `artifacts/routes.ts`.
- `VideoPlayer` in `@g4rcez/components` forwards a ref to the `<video>` element. A viewer exists in `apps/web/src/features/artifacts/viewers.tsx`.
- Versions are implicit (same bot and title, `artifacts/store.ts`).
- No notes, status or approval. No upload route for people: only bots publish (`zetta:artifact` in `modules/chat/tools.ts`).
- Catch up cards are `attention_item` rows. Their kinds are in `packages/core/src/attention-kinds.ts` (`DECISION_KINDS`, `ACTIONS`).

## Implementation

1. **Schema.**
   - `review`: workspaceId, ownerUserId, botId?, projectId?, taskId?, title, kind enum `video|image`, status enum `draft|in_review|changes_requested|approved`, currentVersionId, createdAt.
   - `review_version`: reviewId, artifactId, number, changeNote; unique reviewId + number. Explicit versions replace the fragile title grouping.
   - `review_note`: reviewId, versionId, authorKind enum `person|bot|external`, authorUserId?, authorBotId?, externalName?, anchorKind enum `time|point|region|none`, timeMs?, x?, y?, w?, h? (0..1), body (max 2000), status enum `open|resolved`, resolvedBy?, createdAt.
2. **Server module `modules/reviews/`** (store, service, routes under `/api/reviews`, paginated list). Operations: create from an artifact, add a version (artifact + change note), add / resolve / delete a note, decide (approve | request changes).
   - A decision creates an `attention_item` of a new kind `review` (add to `DECISION_KINDS` and `ACTIONS` with Approve / Ask for changes) and sets the status.
   - Requesting changes moves the linked task to in_progress and wakes the bot through the existing task follow-up path (`modules/tasks`, `docs/decisions/task-follow-up.md`), with the open notes.
3. **Bot tool `zetta:review`** (`modules/chat/tools.ts`): create a review from an artifact, read open notes, resolve a note, add a version with a change note. Writes follow the normal approval rules.
4. **Upload.** `POST /api/artifacts` for people, reusing `classify()`, the size cap and the per-user quota.
5. **Web.** Routes `_auth/reviews.tsx` (list; status, bot and project filters in the URL) and `_auth/reviews_.$reviewId.tsx`.
   - Video: the player ref gives `currentTime`. Shortcuts: Space, J / L, left / right for one frame (1/30 s), Shift + arrows for 1 s, M. A timeline strip with note markers. Click the picture to pin a point.
   - Image: click to pin a point or drag a region.
   - Notes panel with version switcher, "what changed", open / resolved filter and the existing dictation.
   - Sidebar entry with a count, Catch up card, English and pt-BR strings, `ActionHint` on icon buttons.
6. **Live.** Publish a `reviews` topic through `events.publish` (`@zetta/core/live-topics`) so open pages refresh.
7. **Audit.** New audit kind `review` (sealed by plan 028).

## Tests

- Version numbering and uniqueness.
- Note anchors are validated (0..1, `timeMs` within the media).
- A decision creates exactly one attention item.
- Changes requested wake the bot once.
- List contract and workspace isolation.
- A happy-dom test for note placement math.

## Verify

A bot publishes a video, a person pins two notes and asks for changes, the bot publishes V2 and resolves the notes, the person approves. Check it in Helium.
