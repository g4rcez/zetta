# 038: Performance and reliability, the remaining items

- **Created:** 2026-12-25, at commit `8e399615`, from a review of the areas that [037](037-improve-repo.md) lists as not studied.
- **Already done from the same review:** the canvas that never went idle, connections past the first hundred, the output of a run kept in memory, browser screenshots that filled `/tmp`, bot settings loaded with every page, and sending before a document was uploaded. The six fixes are not listed below.
- **Rules:** follow "Database checks" and "Execution rules" of 037. Line numbers were right on the day above; find each symbol by name and confirm the problem before you edit.
- **Evidence:** everything below came from reading the code; the results are in the log of each item. For P1 to P6, measure before and after and write the result in `PERF.md`; undo the change if the gain is within the noise.

| ID  | Item                                                     | Type        | Risk   | Status |
| --- | -------------------------------------------------------- | ----------- | ------ | ------ |
| P1  | Rooms render every message again on each update          | performance | low    | done   |
| P2  | The attention summary counts every card ever made        | performance | low    | done   |
| P3  | Routines and team work poll at full speed                | performance | medium | done   |
| P4  | AI limits run several queries for each bot               | performance | medium | done   |
| P5  | Two 30-second checks have no matching index              | performance | low    | done   |
| P6  | A canvas rebuilds its contexts on each cursor move       | performance | low    | done   |
| B1  | A shared document can miss an edit with several servers  | bug         | medium | done   |
| B2  | A memory job uploads its attachments again on each retry | bug         | low    | done   |
| B3  | "Remember that ..." fails silently                       | bug         | low    | done   |
| C1  | Extract `turnScope`                                      | complexity  | medium | done   |
| C2  | One `runTurnWhenFree` for four busy loops                | complexity  | medium | done   |

Suggested order: B1, P1, P2, B3, C2 with B2, P3, P4, P6, C1, P5.

## Performance

### P1: Rooms render every message again on each update

- **Where:** `apps/web/src/features/discussions/discussions-page.tsx`, `RoomView`: `authorOf` and the `actions` prop of `MessageList`.
- **Problem:** `Line` in `chat/message-list.tsx` is memoized, but `authorOf` returns a new object on each call and `actions` is a new object on each render. So each streamed update and each poll renders every loaded row. `PERF.md` records the same problem in the chat page: 163 to 167 ms for one update of 300 rows, 1.1 to 1.3 ms after the fix.
- **Change:** use stable `Author` objects, as `chat/use-author-of.ts` does, and build `actions` once with a ref to the latest handlers, as `chat-page.tsx` does.
- **Keep the same:** a read-only member sees the owner's name; `system` shows "Zetta"; a read-only room has no close-poll and no edit; the handlers act on the room that is open now.
- **Coverage:** no test mounts a room page. Add one that counts row renders during an update.
- **Log:** 2026-12-26, done. `use-room-author-of.ts` and one memoized `actions`. Mounted room page with 50 rows, rows drawn again when the room's detail changes: 50 → 0. Permanent test: `use-room-author-of.test.tsx`; the page count was a throwaway test.

### P2: The attention summary counts every card ever made

- **Where:** `apps/server/src/modules/features/attention.ts` `attentionSummary`, for `GET /api/attention/summary`. Each open tab asks every 30 to 60 s.
- **Problem:** it groups all cards of the person, but returns only `open` and `acknowledged`. Cards are never deleted, so the cost grows with history.
- **Change:** add `inArray(attentionItem.status, ["open", "acknowledged"])` to the `where`. The index `attention_owner_idx (owner_user_id, status)` already serves it: no migration.
- **Keep the same:** the three numbers.
- **Coverage:** needs a database: `discussions/discussions.integration.test.ts`, `features/wave.integration.test.ts`, `v1-workflows.integration.test.ts`.
- **Log:** 2026-12-26, done. 100,000 cards, 20,000 of the person: 8.0 → 0.03 ms in a throwaway Postgres.

### P3: Routines and team work poll at full speed

- **Where:** `apps/web/src/features/routines/{routines,routine-page,routine-timeline}.tsx` (5 to 10 s) and `features/teams/team-page.tsx` `WorkTab` (5 s).
- **Problem:** their `refetchInterval` does not use `pollEvery` (`lib/query-policy.ts`), so it does not slow down while the live channel is open. An infinite list reads all its loaded pages again. `WorkTab` reads up to 100 turns with their steps and 100 tasks each time, and its key `["teams", id, "work", ...]` is not one that room events invalidate.
- **Change:** use `pollEvery`. For `WorkTab`, use a key under `["discussions", home, ...]` and stay fast only while a turn runs.
- **Keep the same:** fast polling without the live channel. Relative times on the routine pages move only when an answer arrives, so a slower poll needs its own clock. The server sends no event for each step, so a running turn must still be polled. First check that an edit of a routine sends the `routines` topic; only status and run changes were confirmed.
- **Coverage:** `routines/routine-pages.test.tsx`; read whether `teams/team-pages.test.tsx` covers `WorkTab`.
- **Log:** 2026-12-26, done. Creating, editing, pausing and deleting a routine did not send the `routines` topic: now they do, with a test in `routine-chat.integration.test.ts`. Relative times and the timeline have their own clock (`useNow`). `WorkTab` reads every 5 s only while a turn runs.

### P4: AI limits run several queries for each bot

- **Where:** `apps/server/src/modules/engine-accounts/service.ts` `limitTargetsForBots`, for `GET /api/engine-accounts/limits`, the Chief and the MCP tool `get_account_limits`.
- **Problem:** for each bot, one after the other: `payerOf`, `accountOf` (2 queries), and sometimes `workspaceAccount`.
- **Change:** use the batched reads and the choice that `signInNeeds` in the same file already has.
- **Keep the same:** a workspace account that is named is returned also when it is signed out; a `pending` account counts as unmetered; the order of the bots.
- **Coverage:** needs a database: `engine-accounts/engine-accounts.integration.test.ts`.
- **Log:** 2026-12-26, done. `signInNeeds` and `limitTargetsForBots` share `accountChoices`. A test checks that four bots take as many queries as one.

### P5: Two 30-second checks have no matching index

- **Where:** `learning/outcomes.ts` `outcomeDue` (table `reply_outcome`) and `apps/service.ts` `approvalOverdue` (table `app_call`), both asked by the ticker for each workspace.
- **Problem:** when nothing is due, the check can read the whole table, and neither table is ever purged. `reply_outcome` has no index for the part about `origin = 'person'` and a recent `resolved_at`; `app_call` has none on `status`.
- **Change:** a partial index on `reply_outcome (resolved_at) where origin = 'person'` and one on `app_call (created_at) where status = 'pending_approval'`. This is a schema change: ask first, and generate the migration.
- **Measure first:** `EXPLAIN ANALYZE` with 300,000 rows, as `PERF.md` describes. Postgres must combine both `reply_outcome` indexes for the `or`; if it does not, reject this half.
- **Coverage:** needs a database: `learning/learning.integration.test.ts`, `apps/apps.integration.test.ts`.
- **Log:** 2026-12-26, done. Migration `20261226043925_ticker_indexes`. 300,000 rows in a throwaway Postgres: `reply_outcome` 21.7 → 0.01 ms (Postgres combines both indexes), `app_call` 47.4 → 0.01 ms.

### P6: A canvas rebuilds its contexts on each cursor move

- **Where:** `apps/web/src/features/canvas/canvas-board.tsx`: `botReads`, `bots` and `typing`.
- **Problem:** `useQueries` has no `combine`, so its result, and the `bots` map, are new on every render. `typing` is new each time another person moves the cursor. Both are context values, so every visible node renders again.
- **Change:** a stable `combine` for `bots`; rebuild `typing` only when who types where changes.
- **Coverage:** `canvas/canvas-board.test.tsx` mounts the board.
- **Log:** 2026-12-26, done. `useBotsById` for the bots; the typing map keeps its identity while the same people type in the same nodes. Not measured.

## Reliability

### B1: A shared document can miss an edit with several servers

- **Where:** `apps/server/src/modules/drive/doc-hub.ts` `edit` and `onAppended`.
- **Problem:** server B saves edit 6. Before its message arrives, server A saves edit 7 and sets `room.seq = 7`. `receive` then ignores edit 6, because 6 is not above 7. The people on A do not see it, and a snapshot from A can write the file without it. The saved edits themselves stay in the database.
- **Change:** when the saved `seq` is above `room.seq + 1`, read the edits in between (`docs.since(room.docId, room.seq)`), apply them and deliver them, in the same `inRoom` step. Do not wait for `catchUp` there: it uses the same queue and would wait for itself.
- **Keep the same:** the order of the edits, and no echo to the sender.
- **Coverage:** needs a database: `drive/drive-docs.integration.test.ts` has a test with two servers. Add one in which the message of the other server arrives late, and see it fail first.
- **Log:** 2026-12-26, done. The new test in `drive-docs.integration.test.ts` fails on the old code ("shared [here]" without the other server's edit) and passes now.

### B2: A memory job uploads its attachments again on each retry

- **Where:** `apps/server/src/services.ts`, `memoryJobs.useChat`.
- **Problem:** `addAttachment` is inside the loop that waits for a busy conversation, before `startTurn`. Each retry saves the files again, up to 24 extra times. Check first whether something cleans up attachments that no message uses.
- **Change:** upload once, before the loop. Do it together with C2.
- **Log:** 2026-12-26, done with C2.

### B3: "Remember that ..." fails silently

- **Where:** `apps/server/src/modules/chat/service.ts`, `converse`: `deps.memory?.remember(...).catch(() => undefined)`.
- **Problem:** when the save fails, the person gets no receipt, no message and no log line. They believe that the fact was saved.
- **Change:** log the error, without the text of the fact, and tell the person on the answer. The words shown to the person are a decision for the owner.
- **Coverage:** none. Add a test with a memory whose `remember` fails.
- **Log:** 2026-12-26, done. The failure is logged without the fact, and the answer ends with a note, as it does for a bot that was not asked. The note is only on the answer of the chat's own bot.

## Complex code

`createChatService` in `chat/service.ts` has about 10,000 lines; in it `runAnswer` has 788 and `converse` 663. `runOnComputer` in `chat/harness.ts` has 649. Do R7 to R9 of 037 first.

### C1: Extract `turnScope`

- **Where:** `chat/service.ts`, `converse`: `startedBy` and `scope`. New file `chat/turn-scope.ts`.
- **Why:** it is pure, and it decides whether a turn is tainted, which is a safety rule. Only database tests reach it today.
- **Change:** `turnScope({ ... }): ToolScope`, the body moved without changes, with direct tests: a message of the person, a routine, a phone call, an inbound message, a turn with files, a loop step.
- **Coverage:** needs a database: `chat/tools.integration.test.ts` and the `inbound-card` suite.
- **Log:** 2026-12-26, done. `chat/turn-scope.ts` with 11 direct tests. It did not need R7 to R9 of 037 first.

### C2: One `runTurnWhenFree` for four busy loops

- **Where:** `services.ts`: `features.routines.useChat`, `memoryJobs.useChat`, `createLoopDriver` and `runTurn` of `createTaskHeartbeat`. New file `chat/turn-when-free.ts`.
- **Change:** `runTurnWhenFree(start, maxAttempts)` starts the turn, waits 5 s and tries again on `TurnBusyError`, and returns the last message. Each caller keeps its own result and its own limit (24 or 60).
- **Keep the same:** any other error is thrown at once; the same `clientRequestId` on each attempt.
- **Coverage:** none. Test it with a fake `start`; no database.
- **Log:** 2026-12-26, done. `chat/turn-when-free.ts` with 5 tests; `services.ts` has no copy of the loop left.

## Smaller notes, not planned

- `chat/harness.ts` `streamCli`: in the last `finally`, `release()` comes after several `await rm(...)`, and the timer that would release the slot is already cleared. If an `rm` fails, the concurrency slot is never given back.
- `chat/service.ts` `runAnswer`: the row of the reply is saved as `running`, and some later database calls are outside any `try`. If one fails, the row can stay `running` until the server restarts.
- `chat/send-check.ts`: the facts of the last turn stay in memory for up to 200 conversations. Measure the size before you change it.
- `drive/docs.ts` `access`: `drive.get` also reads the path, the shares and the format, and only `node` is used. Small gain.
- The first load is 623 kB gzip after the fix of bot settings. Other routes still import something small of their page for `validateSearch`, for example `TEAM_TABS` from `team-page`. Small gain; measure with a fresh build.
- Two database tests fail at `8e399615` too, on a Mac with Podman: "each run lists the steps of the reply it produced" (`features/routine-chat`) and "without the worker tick, the timer of the server that took the event" (`features/routine-triggers`). A difference between the clock of the computer and that of the Podman machine is a possible cause; not proved. "GET /api/memory pages, filters and sorts on the server" (`memory/memory.integration.test.ts`) fails here as well, in a module that this plan did not change: the order by time is wrong.
- `scripts/test-sleeps.test.ts` fails at `8e399615`: 207 fixed sleeps in `apps/server` (limit 206) and 118 in `apps/web` (limit 116). They came with the last commits of the branch.
