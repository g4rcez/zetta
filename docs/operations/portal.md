# Client portals

A client portal (`/portals`) is a page for one client, opened from a link with no account. The client sees the reviews shared with them, leaves notes, and, with an approver link, approves or asks for changes. How to use it is in [the user guide](../wiki/user-guide/client-portal.md). This page is for whoever runs the server.

## It needs a public address

A link only works for a client who can reach this server. The page that makes links warns when the address Zetta is opened at (`ZETTA_SERVER_URL`) can only be opened on this computer (`localhost`, `127.x`) or on a local network or VPN (private ranges, Tailscale's `100.64.0.0/10`, `.local` and `.internal` names, names with no dot). Put the server behind a public name before sending links to anyone outside.

Portals are **off** by default. An administrator turns them on in Studio, under Settings, setting `portals` (`ZETTA_PORTALS` names it for the server's own default). Off: no link opens, whatever links exist, and no portal or link can be made.

## What is stored

- `portal`: one per client, owned by a person of the workspace (name, optional project, status `active`, `paused` or `revoked`). A closed (`revoked`) portal stays closed.
- `portal_access`: one row per link. Only the SHA-256 of the token is kept, so a link cannot be shown again; a lost link is replaced with **New link**, which closes the old address at once. A link has a label (who it is for), a role (`viewer`: read and leave notes; `approver`: also approve or ask for changes), an expiry (30 days by default, 1 to 365), and when it was last opened.
- `portal_item`: a review (or a task, shown read-only) in a portal, with the state the client left it in.

All three carry the workspace wall. The link is found by its hash across workspaces (`tenant.scan`, the same way a device's credential is, with a read-only policy on `portal_access` only). Everything after that runs in the portal's own workspace.

## What a client can reach

Only `/api/portal/<token>/…`, a router of its own that does not read a session:

- `GET /api/portal/<token>`: the portal, its reviews with versions, the notes written by people outside the workspace (never the owner's or a bot's notes), and its tasks' titles.
- `POST …/reviews/<id>/notes`: a note (at most 2,000 characters, a name of at most 80, a position as for any review note). Stored as an `external` note and shown as text.
- `POST …/reviews/<id>/decision`: `approve` or `changes`, approver links only.
- `GET …/reviews/<id>/versions/<id>/content`: the video or picture of one version, with `Range`, with the sandbox headers of untrusted bytes. Nothing else leaves through it: a page or a document is refused.

An item outside the portal, a version of another review, a review of another workspace, a revoked, expired or unknown link, a paused or closed portal, and portals switched off all answer the same `404 This link does not work.` Every answer carries `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`. A POST must come from a trusted origin and is refused above 16 KB.

## Limits

Per process, in memory: 240 reads and 20 writes a minute for a link, twice that for an address, and 30 links that do not open a minute for an address (so trying tokens stops quickly; a token is 256 random bits, so guessing one is not the risk this is for). The address is the socket address, or the header named by `ZETTA_TRUSTED_IP_HEADER` behind a proxy.

## What the owner sees

- A client's decision closes the review's card in Catch up and raises one that says what happened (`portal_decision`); asking for changes also sends the open notes to the bot, as in [reviews](reviews.md).
- Each thing a client does is written to the activity trail (kind `portal`: `ext_note`, `ext_approved`, `ext_changes`), with the id of the link in the subject. The link's label is on the portal's page. The owner's own steps (made, link made, rotated, closed, paused, deleted) are in the trail too, and sealed with the rest ([governance](governance.md)).
- The portals list shows, for each, how many items need the owner (changes asked for), are with the client, and are approved.
