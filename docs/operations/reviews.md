# Reviews of videos and pictures

**Reviews** (`/reviews`) lets a person and their bots go over a video or a picture: notes pinned to a moment or a spot, versions, and a decision. How to use it is in [the user guide](../wiki/user-guide/reviews.md). This page is for whoever runs the server.

## What is stored

- The files are **artifacts** (`modules/artifacts`): bytes on disk under `ZETTA_ARTIFACTS_ROOT`, named by hash, per person. A review adds no files of its own.
- `review`, `review_version` and `review_note` (migration `reviews`) hold the review, its versions (a number from 1, never reused, each pointing at one artifact) and its notes. All three carry the workspace wall.
- A note holds its text (at most 2,000 characters), who wrote it (a person, a bot, or later someone outside the workspace) and where it points: a moment in milliseconds, a spot or an area as shares of the picture (0 to 1), or nothing. The database checks the shape of each position.
- Deleting a review removes its versions and notes. A file a review uses cannot be deleted from Artifacts (`409 IN_USE`) until then.

## Upload

`POST /api/artifacts?fileName=<name>[&title=<title>]` takes the file as the raw request body, with its type in `Content-Type`. The bytes are hashed and written to disk as they arrive, so a large video is never held in memory. The limits are the artifact limits: 500 MB a file, and the person's Artifacts quota (setting `artifactsQuota`). Over either, the answer is `413` with `TOO_LARGE` or `QUOTA`, and nothing is kept.

## Cards and bots

- Opening a review, or adding a version, raises one Inbox card for the owner (kind `review`, one per review, updated by each new version). **Approve** and **Ask for changes** on the card are the same as on the page; deciding on the page closes the card.
- Asking for changes puts the review's task back to work and posts the open notes in the chat the current file was published from, so the bot reads them in its own turn. With no bot or no chat, nothing is posted.
- Bots use the `zetta:review` block: `create`, `notes`, `resolve`, `version`. After outside content, the writes wait for the person's card like other persistent writes.

## Live updates

Every change publishes the `reviews` topic, so an open review and the list refetch.

## Audit

Each change writes an `audit_event` of kind `review` (`created`, `version`, `note`, `approved`, `changes`, `deleted`), sealed with the rest of the trail ([governance](governance.md)).
