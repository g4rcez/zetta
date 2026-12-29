# 037: Improvement plan for the repository

- **Created:** 2026-12-23, at commit `e9ff206a`, with uncommitted changes from other work in: `README.md`, `apps/server/src/modules/integrations/{account-use,mcp}.ts`, `apps/server/src/modules/integrations/plugins/{oauth2,rest,x,project-stats}.ts`, `apps/server/src/modules/integrations/plugins/br-tax/`, `apps/web/src/features/plugins/plugin-icon.tsx`, `docs/`, `plans/`, `scripts/{dev-certs,zetta}.sh`. No item below edits those files.
- **Scope:** the whole repository, about 615,000 lines of TypeScript. Generated code, migrations and locale files were left out.
- **What this code does:** Zetta is a self-hosted server on which people run AI bots: chat, rooms, routines, memory, mail, phone and plugins. `apps/server` (Bun, Elysia, Drizzle, Postgres) does the work; `apps/web` (React, TanStack) is the interface, also wrapped by the desktop and phone apps.
- **Assumed load:** one team for each installation: tens of people, one or a few server processes. Bot turns take seconds, so a saved query matters on pages that load or poll often, not inside a turn.
- **Checks:** type check `cd <package> && NODE_OPTIONS=--max-old-space-size=12288 bunx tsc --noEmit`, lint `bunx oxlint`, format `bunx oxfmt --list-different`, tests `cd <package> && timeout 300 bun test --timeout 30000 <file>`, everything `bun run verify`.
- **Baseline:**
  - Lint, format and the type check of all 12 packages pass.
  - Web tests: `features/routines/routine-pages.test.tsx` failed when this plan was written. It was a race in the test, which read the row before the bot had loaded on a busy computer. Fixed on 2026-12-23.
  - `apps/server`: 5188 pass, 2650 skip, 0 fail. `apps/desktop`, `apps/landing`, `packages/{auth,core,render,laya,ui,infra}`, `tools` and `scripts`: 0 fail.
  - `apps/cli`: 231 pass, 1 fail ("a public address is used everywhere, without a trailing slash"). The same test passes alone, so it is flaky.
  - Database suites, run on 2026-12-23 with `ZETTA_TEST_DB=containers` (Podman), one path at a time: `src/modules/phone` 257 pass, `chat/tools` 31, `chat/chief-tools` 43, `chat/loops` 10, `chat/ask-first` 6, `chat/tool-card` 8, `chat/bot-list` 11, `src/modules/teams` 30, `features/routine-chat` 7. All with 0 fail and 0 skip.

**Database checks.** Items marked "needs a database" have their tests in suites that skip silently without one. Run them from `apps/server` in one of these ways, and read the output: a run in which the named tests are skipped proves nothing.

- With Docker: `ZETTA_TEST_DB=containers timeout 900 bun test --timeout 60000 <one path>`.
- With Podman, first set what `scripts/test-full.sh` sets: a link named `docker` to `podman`, first on `PATH`; `DOCKER_HOST=unix://<Podman's socket>`; `TESTCONTAINERS_RYUK_DISABLED=true`; `TMPDIR=/private/tmp/zetta-test-full` on a Mac. Then run the same command.
- **One path for each command.** All of `chat`, `teams`, `phone` and `features` in one process made the Postgres container restart in the middle ("the database system is in recovery mode") and 61 tests failed because of it.
- The container is a throwaway one, called `zetta_test` inside. Never point a test at a database that holds data, such as the `zetta-postgres` container of a development installation.

## Items

| ID  | Item                                                        | Type        | Gain                             | Risk   | Depends on | Status   |
| --- | ----------------------------------------------------------- | ----------- | -------------------------------- | ------ | ---------- | -------- |
| R1  | Delete exports that nothing uses                            | dead code   | about -90 lines                  | low    | -          | done     |
| R2  | One factory for the six installation key setters            | duplication | about -60 lines                  | medium | -          | done     |
| R3  | One capped reader for HTTP bodies                           | duplication | 7 copies to 1, about -70 lines   | low    | -          | done     |
| R4  | One rule for "this number is busy" and "used today"         | duplication | about -45 lines, one rule        | low    | -          | done     |
| R5  | One "did the person ask for it" detector for mail and phone | duplication | about -45 lines                  | medium | -          | done     |
| R6  | One hook for the four Studio key forms                      | duplication | about -110 lines                 | low    | -          | done     |
| R7  | One `propose` step in `runTools`                            | duplication | 11 copies to 1, about -60 lines  | medium | -          | done     |
| R8  | Move the team tools out of `runTools`                       | extraction  | `runTools` -170 lines            | medium | -          | done     |
| R9  | Move the loop tools out of `runTools`                       | extraction  | `runTools` -150 lines            | medium | R7         | done     |
| R10 | Read the steps of a page of routine runs in one query       | performance | up to 51 queries to 2 for a page | low    | -          | rejected |

Items are in execution order. Status: `todo`, `in progress`, `done`, `rejected`, `blocked`.

### R1: Delete exports that nothing uses

- **Where:** each name below occurs once in the repository's code: its own definition. Strings, tests, scripts and docs were searched. No package is published (`"private": true`).
  - `apps/cli/src/local/update.ts` `lastUpdate`
  - `apps/server/src/modules/`: `artifacts/storage.ts` `isArtifactKind`; `brief/raising.ts` `isAttentionMark`; `chat/extract.ts` `DOCUMENT_MIMES`; `chat/summary.ts` `SUMMARY_MIN_GAP_BYTES`; `computer/os.ts` `OS_IDS`; `features/service.ts` `REACTIONS`; `integrations/plugins/homeassistant-actions.ts` `replyLang`; `integrations/plugins/local-only.ts` `isLocalInstall`; `mail/parse.ts` `isFileAttachment`; `phone/wire.ts` `CLEAR_MESSAGE`; `runtime/instance.ts` `currentInstance`; `usage/service.ts` `LEARNING_ENGINE`, `UNKNOWN_ENGINE`; `voice/core/audio.ts` `SUPPORTED_RATES`; `work/facts.ts` `taskOwner`; `agui/protocol.ts` `AGUI_PROTOCOL_VERSION`
  - `apps/web/src/`: `components/rail-row.ts` `railGroupLabel`; `features/attention/summary.ts` `attentionLabel`; `features/bots/interview-flow.ts` `READY_BASIC`; `features/mail/mail-search.ts` `DEFAULT_MAIL_PANEL`; `features/reviews/reviews-api.ts` `firstPage`
  - `packages/core/src/`: `attention-kinds.ts` `isUrgency`; `canvas.ts` `isCanvasNodeKind`, `isCanvasEdgeKind`, `ASSET_KINDS`; `engine-accounts.ts` `ACCOUNT_KIND_LABELS`; `model-server.ts` `MODEL_ADDRESS_MESSAGES`; `phone.ts` `PHONE_DISCLOSURE`; `projects.ts` `PROJECT_HEALTH_LABELS`; `settings.ts` `settingDef`, `isSensitiveSetting`; `update-check.ts` `START_COMMAND`; `work-suggestions.ts` `isWorkAction`; `workspace.ts` `WORKSPACE_ROLE_LABELS`
  - `packages/infra/src/core/build.ts` `hasUncommittedWork`; `packages/render/src/reply.ts` `compileUiBody`
- **Problem:** a reader, or an agent that searches, finds these names and must work out that nobody calls them.
- **Change:** for each name, run `git grep -nw --untracked <name>`. If it still has one hit, delete the definition and its doc comment. Then delete imports, private constants and types that only it used. Do not follow the chain into another exported name.
- **Keep the same:** do **not** delete these, although a search also shows one use: exports whose value is a `registerPlugin(...)` call (`PHONE_PLUGIN`, `canvaPlugin`, `brTaxPlugin`, `projectStatsPlugin`: the call registers the plugin), `apps/web/src/lib/three-webgpu-stub.ts` (an alias target in `apps/web/vite.config.ts`), and `apps/landing/src/cast.ts` (used from `.astro` files). `COMPATIBLE_KEY_PURPOSE` and `PUSH_KEY_PURPOSE` are described in `docs/decisions/feedback-wave2-foundation.md`: leave them.
- **Coverage:** none needed; the type checker finds a missed user.
- **Check before and after:** type check in `apps/cli`, `apps/server`, `apps/web`, `apps/mobile`, `packages/core`, `packages/infra` and `packages/render`; `bunx oxlint`; `cd packages/core && timeout 300 bun test`; `cd apps/desktop && timeout 300 bun test --timeout 30000 src` (it imports `packages/core` and has no type check in `verify`).
- **Done when:** `git grep -nw <name>` finds nothing for each deleted name, except the unrelated local function `firstPage` in `integrations/plugins/video-transcribe.ts`.
- **Log:** 2026-12-28: done. 37 exports deleted in 33 files, with the five imports that only they used. Lint and type checks pass.

### R2: One factory for the six installation key setters

- **Where:** `apps/server/src/services.ts`: the `set` method of `transcribeKey`, `mailKeyAdmin`, `wahaKeyAdmin`, `phoneKeyAdmin`, `phoneTwilioKeyAdmin` and `speechKeyAdmin`. Their user is `connectionServices` in the same file. New code goes to `apps/server/src/modules/connections/installation-key.ts`, next to `createInstallationKeyReader`.
- **Problem:** six copies of one 13-line security rule: point the installation at a new key, then revoke the old key, whoever saved it. The copies differ only in the settings field: `transcribeConnectionId`, `mailConnectionId`, `wahaConnectionId`, `phoneConnectionId`, `phoneTwilioConnectionId`, `speechConnectionId`. `services.ts` has 54 commits in 12 months, and each new key adds a copy.
- **Change:**
  1. In `installation-key.ts` add `createInstallationKeyAdmin(deps, slot)` that returns `{ set(id: string | null): Promise<void> }`. `deps` is `{ owner, actorFor, connections: Pick<ConnectionsService, "byId" | "revoke"> }`; `slot` is `{ read(): Promise<string | null>; write(id: string | null): Promise<unknown> }`. Move the body of `transcribeKey.set` there without changes, with `slot.read()` for the load and `slot.write(id)` for the update.
  2. Add the test described under Coverage.
  3. In `services.ts` replace the six bodies, one at a time. `installationKeyDeps` already holds `owner`, `actorFor` and `connections`. `transcribeKey` keeps its own `state` and `secret`.
- **Keep the same:** the order is read the old id, write the new id, stop if there was no old id or it is the same id, then revoke. The new id is saved even when the revoke fails. Errors of `byId` and `revoke` are swallowed; errors of `owner`, `actorFor`, `read` and `write` are thrown (unlike in `createInstallationKeyReader`, which swallows them: do not share its `actor` helper). A connection that is not `active` is not revoked. Do **not** replace `transcribeKey.state` and `secret` with the reader: `secret` throws there and returns `undefined` in the reader. Do **not** include the `revoke` of `createPushKeys`: it lets the revoke error through.
- **Coverage:** none for this body: `connections/{speech,mail,waha,transcribe}-key.test.ts` test the routes with a fake `set`. `services.ts` cannot be imported in a unit test, so the test is written against the moved body before the other five copies change. Add `connections/installation-key-admin.test.ts` with in-memory fakes and literal ids: a first key revokes nothing; a new key revokes the old one with its revision; the same id revokes nothing; `null` clears and revokes; an owner who is no longer a member revokes nothing; a revoke that fails still leaves the new id saved.
- **Check before and after:** `cd apps/server && timeout 300 bun test --timeout 30000 src/modules/connections src/modules/installation` and the server type check.
- **Done when:** `git grep -c "connections.revoke(actor, before" apps/server/src/services.ts` finds nothing, and the new test fails when the `revoke` call is removed for a moment.
- **Log:** 2026-12-28: done. Six bodies to one `createInstallationKeyAdmin`; 7 new tests in `installation-key-admin.test.ts`, which fail when the `revoke` call is removed.

### R3: One capped reader for HTTP bodies

- **Where:** seven copies in `apps/server/src/modules/`: `updates/checker.ts` `readCapped`, `bots/import/grok-source.ts` `readCapped`, `bots/import/avatar.ts` `defaultFetch`, `skills/market.ts` `getRaw`, `integrations/plugins/ics.ts` `readCapped`, `mail/providers/resend.ts` `readLimited`, `integrations/sources.ts` `defaultFetch`.
- **Problem:** each one repeats the same loop: read a chunk, add its size, cancel above a limit, keep the chunk, join at the end. The loop protects the server's memory from a remote site, so it should exist once.
- **Change:** create `apps/server/src/modules/http-body.ts` with `readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<{ bytes: Buffer; truncated: boolean }>`. It stops at the first chunk that takes the total above `max`, cancels the reader, drops that chunk and returns `truncated: true`. In each of the seven places keep the checks before the loop, call the helper, then act on `truncated` as today.
- **Keep the same:** what each caller does is different and stays at the caller:

  | Caller           | No body              | Above the limit                         | Text decoding                      |
  | ---------------- | -------------------- | --------------------------------------- | ---------------------------------- |
  | `checker.ts`     | `""`                 | throws `FeedError("too large")`         | `TextDecoder`                      |
  | `grok-source.ts` | `await res.text()`   | throws `ImportError("FETCH_FAILED", …)` | `TextDecoder`                      |
  | `avatar.ts`      | returns `null`       | returns `null`                          | bytes                              |
  | `market.ts`      | throws `UNAVAILABLE` | returns the part, `truncated: true`     | `Buffer.toString("utf8")` in `get` |
  | `ics.ts`         | `""`                 | throws `TOO_LARGE`, also on the header  | `TextDecoder`                      |
  | `resend.ts`      | `arrayBuffer()`      | throws `tooLarge()`, also on the header | bytes                              |
  | `sources.ts`     | throws `"empty"`     | returns the part, says nothing          | `TextDecoder`                      |

  `TextDecoder` removes a byte order mark and `Buffer.toString` does not, so do not move decoding into the helper. An error while reading is thrown, as now. One accepted difference: `checker.ts`, `market.ts` and `sources.ts` do not catch a failed `cancel()`; the helper ignores it, so the caller's own result is given. Leave out `integrations/plugins/google/drive.ts` (it keeps the last chunk and cuts exactly at the limit), `speech/remote.ts` (it streams) and the readers of child processes.

- **Coverage:** `updates/updates.test.ts`, `bots/import/{grok-source,avatar}.test.ts`, `skills/market.test.ts`, `integrations/plugins/ics.test.ts`, `mail/providers/resend.test.ts`. Not every file tests its limit. Add `http-body.test.ts` with real `Response` bodies: below, exactly at and above the limit in several chunks, an empty body, and a stream that errors. For `avatar.ts` and `sources.ts`, whose default fetch the tests replace, compare the old and the new code by reading.
- **Check before and after:** `cd apps/server && timeout 300 bun test --timeout 30000 src/modules/updates src/modules/bots/import src/modules/skills src/modules/integrations/plugins/ics.test.ts src/modules/mail/providers src/modules/http-body.test.ts` (without the last file before the change) and the server type check.
- **Done when:** none of the seven files contains `getReader()`.
- **Log:** 2026-12-28: done. Seven loops to one `readCapped` in `http-body.ts`; 6 new tests. None of the seven files contains `getReader()`.

### R4: One rule for "this number is busy" and "used today"

- **Where:** `apps/server/src/modules/phone/outbound-facts.ts` `busyOf` and `usedOf` (to keep); `phone/calls.ts` `openCalls` and `usedToday`; `phone/service.ts` `openCallsOf`.
- **Problem:** the rule "ringing for less than 2 minutes, or active for less than 35 minutes" is written three times, and the use of the last 24 hours twice. `outbound-facts.ts` has the times as the constant `OPEN`; the other two files write them in SQL. If one changes, a number can be busy for outgoing calls and free for incoming ones.
- **Change:** in `outbound-facts.ts` move `busyOf` and `usedOf` out of `createOutboundFacts` as exported functions that take `db` first. `createOutboundFacts` still returns both with the same signatures. In `calls.ts` delete `openCalls` and `usedToday` and use the `facts` object that the file already creates: `busy: await facts.busyOf(number.id)` and `facts.usedOf(numberId)` in `overLimit`. In `service.ts` delete `openCallsOf` and call the exported `busyOf(db, row.id)` in `reassign`. Remove imports that become unused.
- **Keep the same:** the bounds (120 and 2100 seconds), `channel = 'phone'`, and that `blocked` calls do not count as used. All callers only test for more than zero. Do not touch `liveCallsOf` in `service.ts` (it is about a person's outgoing calls) or `refusedLastHour`.
- **Coverage:** needs a database: `phone/calls.integration.test.ts`, `phone/outbound.integration.test.ts`, `phone/service.integration.test.ts`. Before the change, check that a test covers `reassign` during a call; if none does, add it to `service.integration.test.ts`.
- **Check before and after:** the database command above with `src/modules/phone`, and the server type check.
- **Done when:** `git grep -n "interval '2 minutes'" apps/server/src/modules/phone` finds nothing outside tests, and `openCalls`, `openCallsOf` and `usedToday` no longer exist.
- **Log:** 2026-12-28: done. `numberBusy` in `outbound-facts.ts` is the one rule; `openCalls`, `usedToday` and `openCallsOf` are gone. It takes `db`, so `service.ts` needs no facts object. `src/modules/phone`: 257 pass before and after; three tests fail when the rule always answers "free".

### R5: One "did the person ask for it" detector for mail and phone

- **Where:** `apps/server/src/modules/chat/mail-policy.ts` `asksToSendMail` and `chat/phone-policy.ts` `asksToCall`, with the private `strip`, `FILLER`, `COMMAND`, `POLITE`, `QUESTION_START` and the clause split in both files.
- **Problem:** the result decides whether a mail or a call goes out without a card, so it is a safety rule. The algorithm, `strip`, `FILLER`, `QUESTION_START`, the `POLITE` template and the clause split are the same in both files. A correction in one is easily missed in the other.
- **Change:** create `apps/server/src/modules/chat/request-intent.ts` with `createRequestDetector({ verb, notNow, content, forThePerson }: { verb: string; notNow: RegExp; content: RegExp; forThePerson?: RegExp }): (personText: string) => boolean`. Move the shared parts there. Each policy file keeps its own word lists and exports its function under the same name: `export const asksToSendMail = createRequestDetector({ … })`.
- **Keep the same:** the word lists are different on purpose and stay in their files: `VERB`; `NOT_NOW` (mail has `minuta`; phone has `script`, `roteiro`, `guion`, `no me`, `no llam*`, `if i`); `CONTENT` (phone also has `about`, `sobre`, `acerca`); `FOR_ME` exists for mail only and is tested on the part before the content. Build each regular expression once, not on each call. If `strip` has other users in one of the files, export it from the new file.
- **Coverage:** `chat/mail-policy.test.ts` and `chat/phone-policy.test.ts`; both run without a database.
- **Check before and after:** `cd apps/server && timeout 120 bun test src/modules/chat/mail-policy.test.ts src/modules/chat/phone-policy.test.ts` and the server type check.
- **Done when:** `const FILLER` and `const QUESTION_START` exist once in `apps/server/src/modules/chat`, both test files pass with no changed assertion, and a test fails when `notNow` is ignored for a moment.
- **Log:** 2026-12-28: done. One `createRequestDetector` in `request-intent.ts`. The old and new functions gave the same answer for 300,538 texts. No phone test failed when `notNow` was ignored, so four cases were added to `phone-policy.test.ts`; they pass on the old code too.

### R6: One hook for the four Studio key forms

- **Where:** `apps/web/src/features/studio/`: `speech-settings.tsx` `SpeechForm`, `transcribe-settings.tsx` `TranscribeForm`, `bot-mail-settings.tsx` `BotMailForm`, `waha-settings.tsx` `WahaForm`.
- **Problem:** all four contain the same `Note` component, the same `run` function (busy state, message, error), the same `saveKey`, the same key buttons and the same message line. A fix to one form does not reach the other three.
- **Change:** create `features/studio/key-form.tsx` with top-level exports only:
  1. `Note`, moved without changes.
  2. `useKeyForm(onSaveKey)`, which owns `secret`, `busy` and `message` and returns them with `setSecret`, `clearMessage`, `run` and `saveKey`. Take the `run` of `speech-settings.tsx`: its `done` may return a string (which means "ok") or `{ kind, text }`, so it accepts what the other three pass.
  3. `KeyActions`, the row with Save key, Remove key and the state text. Props: the hook's result, `keyState`, `minLength`, `note` and `onRemoveKey`.
  4. `FormMessage`, the line with `role="alert"` or `role="status"`.

  Each form keeps its draft, fields, submit, test button and texts. Move the forms one at a time and run the tests after each.

- **Keep the same:** the secret field is emptied before the request starts. The minimum length is 8 for three forms and 1 for `WahaForm`. A new `saved` value resets the draft but not the message. Labels, roles, `name` attributes and class names do not change. The rules in `apps/web/CLAUDE.md` apply: a hook never returns JSX, no component inside a component, all text through i18n.
- **Coverage:** `speech-settings.test.tsx`, `transcribe-settings.test.tsx`, `bot-mail-settings.test.tsx`, `waha-settings.test.tsx` in the same folder.
- **Check before and after:** in `apps/web`, run each file in its own process: `timeout 120 bun test --timeout 30000 ./src/features/studio/<file>`. Then the web type check, `bunx oxlint`, and look at the four forms in a browser at desktop width and at 390x844.
- **Done when:** `git grep -n "function Note(" apps/web/src/features/studio` and `git grep -n "async function run<T>" apps/web/src/features/studio` each find only `key-form.tsx`.
- **Log:** 2026-12-28: done. `key-form.tsx` holds `Note`, `useKeyForm`, `KeyActions` and `FormMessage`. The four test files pass unchanged, and the first render of the old and new forms gave the same HTML in 78 states. Not looked at in a browser.

### R7: One `propose` step in `runTools`

- **Where:** `apps/server/src/modules/chat/service.ts`, function `runTools`. The `insertProposal(db, …)` calls in: `askBeforeSaving`, `askToRun`, the chief branch (`CHIEF_PROPOSAL`), `config`, `skills`, `bot_claude`, `computer_copies`, `create_vm`, `create_bot`/`create_routine`/`create_workflow`, `goal` and `team_goals`: 11 calls.
- **Problem:** `runTools` has about 2,390 lines and an estimated complexity of 501, in the file that changes most often (83 commits in 12 months). Each card repeats the same three steps: insert with the same four fields, add a receipt, add the id to `proposals`. If a new branch forgets `proposals.push`, no card appears.
- **Change:** in `runTools`, next to `fail`, add a local helper:

  ```ts
  /** Writes one approval card and puts it on the reply. */
  const propose = async (
    text: string,
    card: Omit<NewProposal, "ownerUserId" | "proposedByBotId" | "baseVersion" | "resultLink"> &
      Partial<Pick<NewProposal, "baseVersion" | "resultLink">>,
  ) => {
    const row = await insertProposal(db, {
      resultLink: approvalLink(who, scope),
      baseVersion: 0,
      ...card,
      ownerUserId: actor.userId,
      proposedByBotId: who.id,
    });
    receipts.push({ kind: "proposal", id: row.id, text });
    proposals.push(row.id);
  };
  ```

  Import the type `NewProposal` from `./proposals`. Replace the calls one branch at a time. The notes and results of each branch stay in the branch.

- **Keep the same:** the receipt text of each branch, including its cut (`title.slice(0, 120)`, `target.name`, `found.repo`). `config` passes its own `baseVersion` and `baseHash`; the chief branch passes `baseVersion ?? 0`; `goal` and `team_goals` pass their own `resultLink`. If the insert fails, nothing is pushed. The receipt comes before the note. Do not change the `plugin` branch, which gets its card from `createPauseCard`, or the `insertProposal` calls inside `runApp` and `createPauseCard`: those two functions are outside `runTools`. If one of the 11 does something between the three steps, leave it and say so in the log.
- **Coverage:** needs a database: `chat/tools.integration.test.ts`, `chat/chief-tools.integration.test.ts`, `chat/ask-first.integration.test.ts`, `chat/tool-card.integration.test.ts`, `teams/teams.integration.test.ts`. Without one: `chat/skills-tool.test.ts`, `chat/chief-write-after-outside-content.test.ts`, `chat/permission-card-shows-prompt.test.ts`; read which of their tests skip.
- **Check before and after:** the database command above, once for each integration file named under Coverage, and the server type check.
- **Done when:** between `async function runTools(` and `function inboundAllowed(` there is one `insertProposal(` call, in `propose`, plus those that the log names.
- **Log:** 2026-12-28: done. 11 calls to one `propose`. The database suites named under Coverage pass before and after.

### R8: Move the team tools out of `runTools`

- **Where:** `apps/server/src/modules/chat/service.ts`, `runTools`: the branches `c.kind === "create_team"` and `c.kind === "add_to_team"`, and the closures `pickBots` and `roleNote`, which only these two use.
- **Problem:** about 170 lines about teams sit inside the tool loop. The file already has the pattern to follow: `runPollTool`, `runDiscussionTool`, `runArtifact`, `runReview` and `runDrive` are functions next to `runTools`, and the loop only calls them. Both branches also repeat the "no bot called" answer and the grid position of a member.
- **Change:** next to `runDiscussionTool` add `runTeamTool(actor, who, c, receipts, results, fail)`, where `c` is `Extract<ToolCall, { kind: "create_team" | "add_to_team" }>` and `fail` is the helper of `runTools`. Move the two branches, `pickBots` and `roleNote` into or next to it. Each `continue` of a branch becomes `return`. Add one small function for a member's position on the canvas: `{ x: 20 + (n % 3) * 110, y: 40 + Math.floor(n / 3) * 90 }`. In the loop, one branch calls `await runTeamTool(…)`.
- **Keep the same:** all texts to the bot, letter for letter (tests and models read them); the order of the checks; that an error adds the `<kind> failed: …` result and then calls `fail`; `created: false` on the receipt of `add_to_team` and no `created` on `create_team`; the heights `280` and `found.canvas.h`; the member index, which starts at 1 for a new team and at the current member count for `add_to_team`. The audit row before the branches and the final part of the loop stay in `runTools`.
- **Coverage:** needs a database: `create_team` in `chat/chief-tools.integration.test.ts`, `add_to_team` in `chat/tools.integration.test.ts`. First check that the unknown bot, the existing team name and the unknown role are tested; add the missing ones, and see them pass on the old code.
- **Check before and after:** the database command above, once for each path: `src/modules/chat/chief-tools.integration.test.ts`, `src/modules/chat/tools.integration.test.ts`, `src/modules/teams`, and the server type check.
- **Done when:** `runTools` no longer contains `pickBots`, `roleNote`, `deps.teams.create` or `deps.teams.save`.
- **Log:** 2026-12-28: done. `runTeamTool`, `pickTeamBots`, `roleNote` and `memberSpot` stand beside `runTools`. New test first, on the old code: unknown bot, unknown team, name taken, unknown role, bot already in the team, places on the canvas.

### R9: Move the loop tools out of `runTools`

- **Where:** `apps/server/src/modules/chat/service.ts`, `runTools`: the branches `goal`, `team_goals`, `goal_progress`/`goal_done` and `goal_stop`.
- **Problem:** about 170 lines in four branches next to each other, all about `deps.loops`, inside the tool loop. Same pattern as R8.
- **Change:** next to `runTeamTool` (or `runDiscussionTool`) add `runLoopTool(actor, who, c, { scope, conversationId, receipts, notes, results, propose })`, where `c` is `Extract<ToolCall, { kind: "goal" | "team_goals" | "goal_progress" | "goal_done" | "goal_stop" }>` and `propose` is the helper of R7. Use one `if` for each kind that returns at its end. `continue` becomes `return`. In the loop, one branch calls it.
- **Keep the same:** all texts, and whether each goes to `notes` or to `results`; that `goal_done` runs `checkDone` before `report`, and that a refused check calls `refuseDone` and does not report; that `checkDone` gets the receipts of the whole reply so far (pass the same array, not a copy); the harnesses without a done check (`fixture`, `decision`, `ag-ui`); that `goal_progress` alone sends `lesson`; that `goals.find` in `team_goals` stops at the first bad goal while it fills the list.
- **Coverage:** needs a database: `goal`, `goal_progress` and `goal_done` in `chat/tools.integration.test.ts` and `chat/loops.integration.test.ts`; `team_goals` in `teams/teams.integration.test.ts`. No integration test sends `goal_stop`: first add one to `chat/tools.integration.test.ts` for `stop` and for `pause`, and see it pass on the old code.
- **Check before and after:** the database command above, once for each path: `src/modules/chat/tools.integration.test.ts`, `src/modules/chat/loops.integration.test.ts`, `src/modules/chat/loops.test.ts`, `src/modules/teams`, and the server type check.
- **Done when:** `runTools` no longer contains `deps.loops.report`, `deps.loops.refuseDone`, `deps.loops.end` or `checkDone(`. The three `deps.loops?.pause` calls of other branches (`permission` or `escalate`, `handoff`, and the take-over of the computer) stay.
- **Log:** 2026-12-28: done. `runLoopTool` holds the five loop blocks; `runTools` went from 2,390 to 2,060 lines with R7 to R9. New test first, on the old code: `goal_stop` with `stop`, with `pause` and outside a loop.

### R10: Read the steps of a page of routine runs in one query

- **Where:** `apps/server/src/modules/features/routines.ts` `runsPage`, used by the runs route in `features/routes.ts`.
- **Problem:** for each run on the page that has a conversation, one more query reads the newest assistant message between the start and the end of that run. A page has 50 runs by default and up to 100, so one request sends up to 51 (or 101) queries, all at once, to the shared connection pool.
- **Change:** keep the page query. Replace the queries in `page.items.map` with one query for all runs of the page: `routineRun`, filtered by the ids of the page, with `innerJoinLateral` on the newest matching message (`limit 1`), as `chat/conversation-list.ts` and `chat/last-messages.ts` do. Select the run id and the `timeline` part of `message.meta`. Put the result in a `Map` by run id and build `steps` from it. Send no second query when no run on the page has a conversation.
- **Keep the same:** the order of the runs and the cursor; `steps: []` for a run with no conversation or no reply; assistant messages only; `created_at` from `startedAt` to `finishedAt`, both included, and no upper bound while the run is not finished; the newest message wins; labels that are not text are dropped before the last 30 are kept. The dates are now compared inside Postgres with microseconds, not with a `Date` cut to milliseconds: a message in the last millisecond of a run can now be found, which is correct. The page query limits the runs to their owner; the second query uses only those ids.
- **Coverage:** needs a database: "each run lists the steps of the reply it produced" in `features/routine-chat.integration.test.ts` covers one run. First add a test with three runs in one shared conversation, each with other steps, and one run with no reply; see it pass on the old code.
- **Check before and after:** the database command above with `src/modules/features/routine-chat.integration.test.ts`, and the server type check.
- **Done when:** a page of runs sends 2 queries from `runsPage` for any number of runs.
- **Measure:** `hypothesis`. The query count comes from reading the code; the effect on time is unknown. Command: in the integration test, count the statements of one `GET /api/routines/:id/runs` with 50 finished runs, for example with `spyOn(pool, "query")` in a throwaway test; also take the median of 20 requests after 5 warm-up requests. Baseline: not measured yet. Target: 2 queries, and a median that is not worse. Write the result in the ledger in `PERF.md`.
- **Log:** 2026-12-28: rejected and undone. One lateral query gave the same steps with 2 queries, but it was slower: median 6.4 ms against 3.9 ms for a page of 50 runs in a chat of 2,000 replies (40 requests after 5 warm-ups, embedded Postgres on the same computer, repeated). The old queries run at the same time on several connections; the lateral join does the same scans one after the other. Not measured: a database on another computer, or many requests at once. The test with several runs in one chat stays.

## Decisions for the user

None are open. Decided by the owner on 2026-12-23:

- **Database suites:** run them on a throwaway test database, as described under "Database checks". R4 and R7 to R10 are not blocked.
- **The red `routine-pages` test:** fixed first, as a separate change.
- **`packages/core/src/maturity.ts`:** deleted with its test, and the sentence in `scripts/e2e/README.md` that pointed to it.

## Found, not planned

- `apps/cli/src/install-script.test.ts`: "a public address is used everywhere, without a trailing slash" failed once in the full run and passed alone. Fixed on 2026-12-28. The tests took a free port from the range the system hands out to any program, so another one could take it before the installer checked. They now pick one below that range: 2 of 48 runs failed before (12 at once), 0 of 72 after.
- `apps/server/src/services.ts` `resumeInterruptedRuns`: when `startTurn` fails with any error except `TurnBusyError`, the function returns with no log, and the outer `.catch(() => {})` hides the rest. After a restart, a run that cannot be resumed disappears silently. Fixed on 2026-12-28: `modules/chat/resume.ts`, on `runTurnWhenFree`, with tests.
- `apps/web/src/features/portals/portal-links.tsx`: the copy button has no error handler. On a page that is not secure, or when the browser refuses, the person sees nothing. Fixed on 2026-12-28 with `useCopy`.
- `apps/server/src/modules/workspaces/operator.ts` `remove`: puts the workspace id into `sql.raw` text. Not exploitable today, because `found(id)` first looks the id up in a `uuid` column. Fixed on 2026-12-28, in `export` too: the id is a bound parameter.
- `apps/web/src/features/artifacts/artifacts-api.ts` `formatSize`: writes `KB`, `MB` and `GB` in the code, while `features/server-monitor/format.ts` `formatBytes` formats sizes by language. The output differs, so a merge is a visible change. Done on 2026-12-28 at the owner's request: `formatSize` is gone and sizes read "1.5 kB" (Portuguese "1,5 kB") and "812 bytes".

## Done outside the items

- 2026-12-28: nine more route files use `createGuardedRoute` in place of their own copy (`agui`, `bot-import`, `computer`, `connections`, `engine-accounts`, `knowledge`, `memory`, `preferences`, `push`). `guarded-routes.test.ts` was written on the old code first. `mail`, `output-styles`, `integrations` and `skills` keep theirs: they answer with a `Response` of their own or pass other values.
- 2026-12-28: `snapshotOfBot` is gone (`snapshotBotConfig` does it), `toBase64` and `pill` exist once in the web app.

## Left out

- `runTools`, other large branches (`inbound` 127 lines, `skills` 115, `plugin` 111, `browser` 106, `credential` 98): same pattern as R8; plan them when R8 and R9 have proved it. `plugin` and `browser` share state with the loop and are harder.
- `converse`, `runAnswer`, `runOnComputer` (estimated complexity 160 to 190): each is one long sequence with shared state; needs its own study.
- `ChatPage`, `Composer`, `InstallOnboarding`, `RoomView`: long but flat; not studied enough to plan.
- `b64`, `unb64` and `badToken` in four mail drivers: identical, but only 12 lines each.
- `GooglePasteStep` and `MicrosoftPasteStep`: identical except for three texts; about 45 lines.
- `chat/images.ts` `saveDocument` and `saveImage`: differ only in the file extension; about 12 lines.
- `learning/lessons.ts` `views`: one query for each different bot on the page; few bots, small gain.
- `projects/store.ts` summaries: filters all tasks once for each project, in memory and on small lists.
- `runtime/journal-{files,layout,lock}.ts`: shared file checks with different error types, security code, 2 commits in 12 months.
- `engines/setup.ts` and `firecrawl/setup.ts`: similar request cards, but the install flows change for different reasons.
- `wallToInstant` in `features/schedule-text.ts` and `brief/schedule.ts`: same method, different handling of seconds and arguments; about 8 lines.
- `signalGroups` and `cleanup` in 9 files of `scripts/e2e`: identical, but checking a change needs nine real browser runs.
- OAuth token requests of Google, Microsoft and Reddit: the redirect, header and revocation rules differ on purpose.
- Own copies of `isRecord` in 7 server files that return `{}`: one line each.
- About 60 functions that are exported but used only in their own file: only the word `export` is unnecessary.

## Not checked

- Docker, virtual machine and real browser suites, the other database suites, builds, `drizzle-kit`, end-to-end scripts, and `apps/mobile` and `packages/db` unit tests: not run.
- No performance was measured; R10 comes from reading the code.
- Complexity numbers are estimates: decision points plus one, counted from the syntax tree.
- A scan of the syntax tree covered every TypeScript file for identical functions, complexity and unused exports. The bodies of many files were not read, mainly in: `modules/{audit,desktop-link,people,preferences,profile,terminal,web-static,zetta-mcp,connections,engine-accounts}`, `apps/web/src/features/{canvas,memory,onboarding}`, `packages/{db,ui,laya,auth}`, `apps/landing`, and most of `apps/cli` and `apps/desktop`.
- `.astro`, Swift, Kotlin and shell files were not analyzed.

## Execution rules

For the agent that executes this plan:

1. Read the project instructions first (`CLAUDE.md`, and `apps/web/CLAUDE.md` for web work). They take precedence over this plan.
2. Do only the items that the user asked for, one at a time, in order. Do not start an item before its dependencies are `done`.
3. The code can have changed since this plan was written. Find each symbol by name, not by line number, and confirm that the problem still exists. If it does not, set the item to `rejected` with the reason.
4. Run "Check before and after" before you edit, to get your own baseline. "Done when" is not true yet at this point.
5. If coverage is `none`, first add a test that records the current behavior, and see it pass on the old code. R2 describes its own exception. If a needed test environment is missing, set the item to `blocked` and ask the user.
6. Keep behavior the same: outputs, errors, side effects and their order, and the public API (names that code outside this repository can use). Do not remove validation or error handling. Do not change existing test assertions. If one must change, stop and tell the user.
7. Ask the user before you add a dependency, or change a public API, a schema or access control.
8. After the change, run the check again and confirm "Done when". If one fails and you cannot fix it in two attempts, undo your own edits by hand and set the item to `blocked`. Do not use `git checkout`, `git reset --hard` or `git stash`, because other processes can edit the same files.
9. For a performance item, measure before and after in the same conditions, several times. If the gain is within the noise or below the target, undo the change and set the item to `rejected`.
10. If the result is not easier to read, shorter or faster, undo it and set the item to `rejected`.
11. After each item, update its status and write one line in its log: the date, the result, the check that you ran, and the before and after numbers. Then start the next item.
12. Record new problems under "Found, not planned". Do not fix them in the same change.
13. Commit only if the user asks, with one commit per item.
14. Format only the files that you changed: `bunx oxfmt --write <files>`.
