# Implementation Plans: cursor pagination on every list GET

Written by the improve skill on 2026-12-05 against commit `76449dd0`.

**Before executing any plan:** the working tree held about 480 modified and 29 untracked files that were not committed, and another session was still editing it, including `tasks/`, `chat/`, `integrations/` and much of `apps/web`. An executor in a git worktree sees only committed code. Commit that work first, then re-check each plan's "Current state" against the new commit.

## Contract (all plans)

- Every GET that returns a list answers `{ items: T[], nextCursor: string | null }`.
- Requests use `?cursor=&limit=`. `limit` defaults to 50, maximum 100. The cursor is opaque base64url.
- A metadata key may sit beside `items` only if the route already returns one today.
- Small fixed lists follow the same contract.
- Screens that need a whole list: scroll to load more, search with `?q=` in pickers, take counts from the server, look up by id with `GET /x/:id`. "Fetch all pages" only where a plan names the screen and says why.
- Server and web change in the same commit for each area.
- Add `listPage()` beside each store's `list()`. Do not change `list()`: MCP, chief and chat tools call it directly.
- Out of scope: Better Auth `/api/auth/*`.

## Execution order & status

| Plan | Title                      | Priority | Effort | Depends on    | Status |
| ---- | -------------------------- | -------- | ------ | ------------- | ------ |
| 001  | Contract foundation        | P1       | M      | none          | DONE   |
| 002  | People and workspace lists | P2       | M      | 001           | DONE   |
| 003  | Integrations and machines  | P2       | L      | 001           | DONE   |
| 004  | Small bot config lists     | P2       | M      | 001           | DONE   |
| 005  | Tasks                      | P1       | L      | 001           | DONE   |
| 006  | Conversations              | P1       | L      | 001           | DONE   |
| 007  | Messages and chat children | P1       | L      | 001           | DONE   |
| 008  | Bots                       | P1       | L      | 001, 006, 007 | DONE   |
| 009  | Activity, routines, work   | P2       | L      | 001           | DONE   |
| 010  | Knowledge and content      | P2       | L      | 001           | DONE   |
| 011  | Strict guard and docs      | P2       | S      | 002-010       | DONE   |

## Scope of each plan

- **002:** team-roles, teams, teams/:id/people, candidates, people (`q`), workspace/all, operator, members, invitations, identity/invitations, profile/sessions, org/links, engine-accounts (and `/people`), settings. Member and owner counts (`workspace/people-panel.tsx`) move to the server.
- **003:** plugins, plugins/catalog (server field `installed`), bots/:id/plugins, mcp servers and tools, bots/:id/integrations, sources, connections (use the existing `listOwned` in `connections/store.ts`), bots/:id/connections, inbound, computer sessions/vms/profiles/machines, devices, phone numbers/bots/optouts/calls.
- **004:** harnesses, folders (and the `/api/workspaces` alias), approval-rules, bot skills, files, hooks, peers, routine triggers, playground languages, output-styles, skills suggestions/updates, bot-import/grok, apps/tools, app-bot ids. "Fetch all pages" allowed only for sets saved whole (peers, hook reorder, app-bot ids).
- **005:** `/api/tasks?status=&projectId=&parentTaskId=` lists top-level tasks with `subtaskCount`; new `/api/tasks/summary` for counts; one infinite query per board column.
- **006:** `/api/conversations` keyset on (pinned, favorite, updatedAt, id) with `q`; find-by-id falls back to `GET /conversations/:id`; cache writers in `chat/sidebar-data.tsx`.
- **007:** messages (page ordered oldest to newest, `nextCursor` means older, `around` kept, per-row `hasMore` removed, "load older" in the chat); revisions, pins, loops, delegations, proposals.
- **008:** `/api/bots?q=`, new `GET /api/bots/:id`, `/api/bots/status?ids=`. About 40 web consumers. Do not run alongside 007 (both touch `chat-page.tsx`).
- **009:** activity and routine runs (`nextBefore` becomes `nextCursor`), attention, routines, routines/unread, workflows and runs, snapshots, catch-up, discussions (move unbounded `turns`/`tasks` to list routes), discussion revisions.
- **010:** memory (`shared` moves to `/api/memory/shared`, `/wiki` aliases follow), suggestions, lessons, findings, learning, bot revisions and drive, skills, apps and calls, artifacts, playgrounds and runs, search, message sources and knowledge, projects and candidates, agenda, mailboxes and mail conversations.
- **011:** delete the legacy allowlist, document the contract in `TECH.md`, sweep `scripts/e2e`.

## Not lists (permanent exemptions)

Single-resource GETs with bounded child arrays; scalar arrays in `/preferences`, `/computer/capabilities`, bot activity series, routine summary, conversation turn; maps (`/feedback`, `/catch-up/summary`); `/memory-graph`.

## Findings considered and rejected

- Signing cursors: not needed, because each query keeps its access `WHERE`.
