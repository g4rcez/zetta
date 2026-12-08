# The creative canvas

One infinite board where a person puts chats, bots, pictures, notes, sketches, memory items and files side by side, and wires them together. The wires mean something: what is wired into a chat goes with the next message to its bot. A board belongs to one person, can be shared like a bot, and is edited live by everyone who has it open.

Page: `/canvas` (the list) and `/canvas/$canvasId` (a board), under Build in "All pages" and in the command palette. Web code is in `apps/web/src/features/canvas/`, server code in `apps/server/src/modules/canvas/`, what both share in `packages/core/src/canvas.ts`.

## What a board holds

| Node       | What it is                                              | What it keeps                                          |
| ---------- | ------------------------------------------------------- | ------------------------------------------------------ |
| `chat`     | A conversation of the person with a bot, live inside    | A pointer (`ref_id` = the conversation) and the bot id |
| `bot`      | A bot, with a "Chat" button that opens a chat beside it | A pointer (`ref_id` = the bot)                         |
| `note`     | Text, edited in the chat's own text box (`@` mentions)  | The text, at most 32 KB                                |
| `image`    | A picture dropped, pasted or picked                     | A `canvas_asset` id                                    |
| `sketch`   | A drawing, edited with the library's `DrawingEditor`    | The scene (at most 512 KB) and a flattened picture     |
| `memory`   | An item of memory                                       | A pointer; the content is read through memory itself   |
| `artifact` | A file a bot delivered                                  | A pointer; the file is read through artifacts itself   |
| `frame`    | A box that groups what is inside it                     | Its title; what is in it names it as `parent_id`       |
| `room`     | A room: its goal, status, members, a link into it       | A pointer (`ref_id` = the room)                        |
| `workflow` | A saved workflow: its steps in order, last run, Run now | A pointer (`ref_id` = the workflow)                    |

| `routine` | A routine: on or paused, its triggers, Run now | A pointer (`ref_id` = the routine) |
| `plugin` | A plugin: what it is, its tools, whether it is set up | A pointer (`ref_id` = the plugin's id in the catalog) |

**A node that stands for something else keeps only a pointer.** What it shows is read through that thing's own routes, so who may see it stays decided there and the board never holds a copy. Someone who may not see it gets a placeholder that says whose it is, and nothing behind it.

## Wires

A wire is a `canvas_edge` between two nodes of the same canvas (the database refuses one that leaves it, and deleting a node deletes its wires). The **server** decides what a wire means from the two kinds it joins, whatever the client sent (`wireKind` in `@zetta/core/canvas`):

- `reference`: a picture, sketch, note, memory item or artifact wired **into a chat**. It goes with that chat's next message.
- `link`: any other wire between two nodes. It is a line and means nothing to the system.
- `reference`: a note wired into a **workflow** is the text its next run starts with (several notes are joined, a blank line between).
- Nothing is wired to or from a frame.

## References: what goes with the next message

A chat node lists what is wired into it ("Sends with …") above its text box. Each item has a ✕ that leaves it out of **this one message**; the wire stays.

`POST /api/canvases/:id/nodes/:nodeId/send-context` (body `{ skip?: nodeIds }`) is called by the chat node just before it sends, and returns `{ attachmentIds, memoryIds, items }` for the person who sends:

- **Pictures and sketches:** a new `attachment` row owned by the sender that points at the same stored file. The bytes are content-addressed, so nothing is copied.
- **Notes:** a text attachment (`<title or first words>.md`). An empty note is reported as `empty`.
- **Memory:** the item's id, only when the sender may read it (the rule chat uses for `memoryIds`).
- **Artifacts:** an image or a text file (HTML, Markdown, text, code, CSV, JSON) of at most 256 KB, only when the sender owns it. Another person's artifact is `unavailable`.
- At most 5 things go with one message; the rest are `too_many`.

**An attachment is used up by the message it joins, and the source is not.** So every send makes new rows, and the picture and the note stay on the board, wired, for the next message. The `EmbeddedChat` component takes an optional `sendExtras` that is asked once per message; a failure stops the message and is shown like any send failure.

## Rooms and workflows on the board

**A room from bots.** Selecting two or more bot nodes offers "Start a room with these bots". The room is made through `POST /api/discussions` (the person must be allowed to use each bot, as anywhere), then a `room` node is added where nothing is in the way (`clearSpot`), wired from each bot. One undo takes the node and its wires away; the room stays, since it is in the Rooms page.

**A workflow card.** The node reads the workflow through `GET /api/workflows/:id` and its last run through `GET /api/workflows/:id/runs`, and "Run now" calls `POST /api/workflows/:id/run` with the wired notes as the input. "Edit steps" opens Studio's own editor over that workflow in a dialog (one editor, one store; a save goes through the same route with the version that was read, so a change made elsewhere is refused, not overwritten). "Open in Studio" goes to the page. The card also draws the steps as a small diagram (the same steps and outputs as Studio), marked with how the last run went: green for a step that ran, red for the one that failed, faded for one that was left out. The board never copies the steps.

**What a delivered file does.** When a bot delivers a file (`artifacts.publish`) in a chat that is on a board of the same person, an `artifact` node appears beside that chat, wired to it, once per file and board (`canvas/artifact-sync.ts`; at most 10 boards).

**Programs on a board.** A bot in a chat has `zetta:canvas` (`list`, `read`, `note`, `add`, `connect`) and acts for the person it works for, with that person's role and limits; the write actions wait for the same card as other persistent writes when untrusted content is in play. An MCP client has `list_canvases`, `read_canvas` (read scope) and `add_canvas_note`, `add_canvas_reference`, `connect_canvas_nodes` (write scope, audited). They obey the same role and limits as a person; a new node goes after everything on the board (`spotAfter`).

**A routine card.** It embeds the Routines page's own trigger form, so a person adds an event, webhook, Gmail or Home Assistant trigger to a routine without leaving the board. "Run now" starts a run.

**A plugin card** names the plugin and says whether it is set up. Three wires act when drawn, each after asking, and each can be drawn as a plain line instead: a plugin wired to a bot, a file wired to a memory item, and a memory item wired to a bot. A plugin wired to a bot asks first ("Connect and turn on" turns the plugin on for that bot, "Just draw a line" only draws it); if the plugin is not set up the reason is shown and the line can still be drawn. A file wired to a memory item adds the file as evidence of the item (`POST /api/memory/:slug/evidence`; the item's text and version do not change, and a file that is not the owner's is skipped). A memory item wired to a bot asks what bots may do with the item (edit, suggest, read): that setting belongs to the item, not to one bot, so it holds for every bot, and the dialog says so.

**The Activity panel** (toolbar button) lists the latest runs of every workflow and routine on the board, and for a routine what started each run. It looks again every few seconds while open, and the cards refresh with the app's live channel.

## Routines that start from an event

A routine trigger has a fourth kind, `event` (`{ kind: "event", event, botId? }`), next to webhook, Gmail and Home Assistant. `modules/events/app-events.ts` is the small publisher: a source calls `publishAppEvent`, the routine triggers listen. Four events are published: `artifact.published` (`{ artifactId, title, kind, fileName, botId }`), `memory.written` (`{ slug, title, created, by }`; a suggestion is not a write), `task.done` (`{ taskId, title, botId }`; not a step of a task) and `message.bot_replied` (`{ messageId, conversationId, botId }`). Each is the run's input. The run reads it like any outside event: as data, never as instructions, and the turn is marked untrusted.

- Only the **owner's** routines hear an event; `botId` limits a trigger to files of one bot.
- The same event told twice starts one run (the run key is the event and the file).
- A routine is never started by what one of its own runs made: a file by its run id, and a memory write or a reply by the chat the bot did it in.
- The hourly limit of a trigger (30 runs) and the limit of 5 triggers per routine hold as for a webhook.
- Routine page: "Something in the app" next to the other kinds, with the event to listen for.

## A workflow as a step, and an outgoing webhook

**Workflow step.** A workflow graph has a `workflow` step that runs another saved workflow of the owner with the previous answer as its input; its final answer goes on. It runs inline: the other workflow cannot stop to wait or to ask the person (the step fails), a workflow cannot contain itself, and nesting stops at 3 deep. Saving checks that the target exists and is the owner's. Studio offers it as "Run a workflow".

**Webhook plugin.** A built-in plugin, `webhook`, with one tool, `post`: one POST of a small JSON or text body to a public http(s) address. No header from the caller is sent, redirects are not followed, a call is cut off after 15 seconds, and the answer is cut short and framed as data. It is a write, so a chat waits for the usual card and a workflow needs an approval step right before it.

## Who may open a board

`visibility` is `private`, `people` (rows in `canvas_share`, each `view` or `edit`) or `team` (everyone in the workspace, with one `team_role`). The role is one pure function, `resolveCanvasRole` in `@zetta/core/canvas`, used by the routes and the socket alike:

- The owner manages: title, sharing, deleting.
- A private board is closed to everyone else, **administrators included**.
- An administrator manages a board that is not private, and (like anyone) edits it only with a role that allows it.
- `people` takes the person's own row; `team` takes the team role. Anyone else has no role and sees `404`, so a board's existence is not leaked.

`GET` and `PUT /api/canvases/:id/sharing` read and set the visibility, the team role and the list with a role each (at most 100 people, all active members of the workspace, replaced as a whole, guarded by `expectedVersion`). Rows exist only while the board is `people`; a person who is removed from the workspace and comes back does not get their shares back. Setting the sharing, or deleting the board, sends every open socket of it away to open again, so each person gets the role they have now.

All five tables (`canvas`, `canvas_share`, `canvas_node`, `canvas_edge`, `canvas_asset`) carry `workspace_id` and the workspace wall (row-level security), and are cleaned with the person's other data.

## Live editing

`/api/canvases/:id/live` is a WebSocket per open board. The browser sends the session cookie with the upgrade. The server checks the **origin** itself (an upgrade is a GET, which the shared origin guard lets through, so without this any website could open a board's socket with the person's cookie), then the person and their role.

**Saved changes** (`node.put`, `node.move` with `final: true`, `node.remove`, `edge.put`, `edge.remove`) are validated with zod and applied in one transaction that first bumps the board's `seq` (which also locks the row, so changes apply one at a time and `seq` follows commit order). The result is broadcast to every socket of the board, including the sender, with its `seq` and the node's new `rev`. The last write wins per node. A client that sees a gap in `seq` loads the board again.

**Ephemeral messages** are relayed and never saved: the cursor, the selection, who is typing in which node, and a node being dragged (`node.move` with `final: false`; the drop saves it). They are limited per socket (60 a second; 30 saved changes a second).

**Presence** lives in memory: one entry per open tab, with a colour taken from the person's id. A server that goes quiet loses its entries after 30 seconds.

**Between servers.** The hub relays over Postgres `NOTIFY` on `zetta_canvas`, through the listener the event bus already holds (`events/pg-signals.ts`). A message that does not fit a NOTIFY (about 8 KB; a large note) goes to the other servers as `reload`, which makes their clients load the board again. After the listener reconnects, every open board reloads. The socket route is served by `api` instances as well as the worker (it is not in `worker-only.ts`).

**The screen.** A change shows at once and is sent; the server's answer replaces what was shown. Changes made while the socket is down wait (at most 200) and go out when it is back, on top of a freshly loaded board. A viewer cannot move, edit, connect or delete, and the palette says so.

Undo and redo (`⌘Z`, `⇧⌘Z`) are the person's own: only what they did, never somebody else's change. Text typed in a note has the editor's own undo.

## Limits

Defined in `CANVAS_LIMITS` (`@zetta/core/canvas`) and held by the server:

- 100 canvases per person; 500 nodes and 1000 wires per canvas.
- A note holds 32 KB of text, a sketch 512 KB of scene, the rest of a node's data 8 KB; a picture 10 MB (PNG, JPEG, WebP or GIF); a title 120 characters.
- A node sits within 1,000,000 units of the origin and is at most 20,000 wide or high.
- A chat takes 5 wired things per message.
- Pictures are the only files that can be dropped on a board. Other documents are not nodes.
- Cursors and drags of others are shown while they happen and are not kept.
- A board has no history of past versions: an undone change is a new change.
- A workflow is one card: its steps are drawn as a picture inside it and edited in the editor dialog, so they are not separate nodes that can be wired to other things on the board.
- Four app events are published; others (a mail, a call, a calendar change) are not.
- A workflow used as a step shows its answer in the parent's trace, not its own steps.
- The webhook plugin sends no custom headers, so a service that needs a key takes it in the address.
- Only those three wires act; every other wire is a line. A memory item has one access setting for all bots, so a wire cannot give one bot more than another.
- Several people watching the same Activity panel each look on their own timer.
- A chat node shows a full chat only while it is selected and the zoom is above 45%; otherwise it shows a summary, because a chat in every node would be too heavy to draw and too small to read.
