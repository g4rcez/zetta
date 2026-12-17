# 035. Files and documents (Drive)

**Goal:** a workspace file tree that people and bots share, with documents edited together.

## What exists today

- No folder table, no document editor, no CRDT. No Yjs, tiptap, prosemirror or lexical in any `package.json`.
- Artifacts store files by content hash with per-user quotas (`apps/server/src/modules/artifacts/storage.ts`, `store.ts`), but only bots create them until plan 029 adds upload.
- Memory pages have versions and an optimistic lock (`memory_item`, `memory_revision`, `expectedVersion` in `modules/memory`).
- The canvas is the only live surface: `/api/canvases/:id/live`, last write wins, Postgres NOTIFY fan-out capped at 6.5 KB (`modules/canvas/live.ts`).
- CodeMirror is in the web app. A read-only text file store exists (`modules/chat/files.ts`).
- Password vaults already exist as the Bitwarden, 1Password and OpenBao plugins, so there is no vault work here.

## Implementation (phased, each phase shippable)

- **a. Drive foundation.**
  - `drive_node`: workspaceId, parentId, kind enum `folder|file`, name, ownerUserId, visibility enum `private|workspace|people`, artifactId or blob reference, sizeBytes. `drive_share` for chosen people.
  - Reuse artifact storage, `classify()`, quota and viewers. People upload through the route added in plan 029.
  - List, move, rename, soft delete with restore, search.
  - Web `_auth/drive.tsx` with the path in the URL.
  - Bot tool `zetta:drive` (list, read, write, move). Writes follow the approval rules used for artifact paths.
- **b. Documents.** Markdown documents on CodeMirror. **Decision needed before starting:** adopt Yjs (a `doc_update` table, batching below the NOTIFY cap, snapshots into a `memory_revision`-style history, presence reusing the canvas live pattern) or begin with optimistic locking. Recommendation: Yjs with the CodeMirror binding. Ask before building.
- **c. Sheets and slides.** No editors yet. Open CSV through the artifact viewer and let bots make sheets or decks through the Playground. Revisit once a and b are in use.

## Tests

- Tree invariants: no cycles, unique names per folder.
- Visibility and share matrix.
- Quota.
- Soft delete and restore.
- Bot write approvals.
- For b: convergence tests with two clients.

## Verify

Upload, organise, share with one person, have a bot read a file and propose a write. For b, open one document in two browsers.
