# Governance: the sealed activity trail

Zetta keeps a privacy-safe record of what happens in a workspace: bot runs, tool calls, approvals, role and setting changes, account connections. **Studio > Governance** lets an owner or administrator seal that record, export it as evidence for an audit, and check a copy later. Anyone can check an exported copy offline, with no access to the server.

The record holds ids, closed reason codes and counts. It never holds what people wrote or what bots answered (see [the security plan](../security/plan.md)).

## How it is sealed

- Each closed UTC day of a workspace's events is **sealed**: the events, in id order, are hashed together with the previous seal's hash, and the result is signed with the installation's Ed25519 key. Seals chain, so removing, replacing or reordering one shows.
- A day is sealed an hour after it ends. The hour covers rows whose timestamp is their transaction's start, which can be a little before they are saved.
- A quiet stretch with no events is folded into the next seal, so nothing between two seals is left uncovered.
- Events newer than the last seal are not sealed yet. A pack lists them, and they do not fail a check.
- The signing key is made the first time it is needed. Its private half is stored sealed under a key derived from `ZETTA_CONNECTION_KEY` and is never shown or sent. The public half is on the Governance page.

## The Governance page

Owners and administrators see it in Studio. It shows how far the trail is sealed, and offers:

- **Export pack (JSON)**: the events and seals of a date range, the public key, the approval decisions in that range (who proposed each, and whether the person, the end-of-turn auto-apply or an "always allow" rule decided it), and a manifest. The range is widened to whole sealed days, since a seal can only be checked against all of its day. A range is at most 366 days. A root also gets the installation's own sign-in events, marked as not sealed.
- **Export events (CSV)**: the events only, for reading in a spreadsheet. Cells that start with `=`, `+`, `-` or `@` are written as text. A CSV cannot be checked.
- **Check a pack**: choose an exported pack to check it in the browser.
- The **signing key**, to copy and keep.

The range is in the address (`?from=2026-11-01&to=2026-11-30`). Each export is itself recorded in the trail.

## Checking a pack offline

```sh
zetta audit verify activity-2026-11-01-2026-11-30.json
```

It recomputes every seal from the events in the file and checks the chain and every signature. The exit status is 0 when the pack is intact, 1 when something does not match, and 2 when the file is not a pack. What it can report:

| Finding             | Meaning                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| `event_missing`     | A sealed day holds fewer events than its seal counted.                         |
| `event_added`       | A sealed day holds more events than its seal counted.                          |
| `event_changed`     | The same number of events, but their content no longer matches the seal.       |
| `seal_chain_broken` | A seal does not chain to the one before it.                                    |
| `gap`               | Seal numbers skip one.                                                         |
| `signature_bad`     | A signature is not valid for its seal.                                         |
| `key_unknown`       | A seal names a key the pack does not hold.                                     |
| `event_unsealed`    | An event is newer than the last seal. Listed only; it does not fail the check. |

A check proves the pack matches what this installation sealed, provided you trust the public key: compare it with the key on the Governance page, or one you kept earlier.

## Retention

The setting **How long the activity trail keeps its events** (Studio > Server settings) is 1 year, 2 years, 5 years or forever (the default). A workspace may set its own; with none set, the server's value counts. After that time, sealed events are removed, hourly. An event no seal covers is never removed.

The seals of a pruned day stay and are marked. A pack still checks their chain and signatures, but the events themselves can no longer be recomputed, and a pack cannot tell a day pruned on purpose from one whose events were deleted. Export a pack before the retention passes if you need the events checked later.

## What this is, and is not

It is tamper-evident evidence that the recorded events are the ones that were sealed. It does not record what a person or bot said, it cannot show an event that was never recorded, and an installation's administrator who also controls the server could in principle replace the whole trail and its key. Keep a copy of the public key, and exported packs, somewhere the server does not control.

## Where it lives

`packages/core/src/audit-seal.ts` (the hashing, signing and `verifyPack`, shared with the `zetta` program), `apps/server/src/modules/audit` (keys, the daily seal, retention, export, routes), the ticker units `audit:seal` and `audit:retention`, the tables `audit_seal` and `audit_signing_key`, and `apps/web/src/features/studio/governance.tsx`.
