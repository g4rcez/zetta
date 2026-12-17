# Drive

The workspace's folders and files, shared between people and their bots (Drive under Knowledge in All pages, `/drive`). Code: `apps/server/src/modules/drive/`, tables `drive_node` and `drive_share`.

## The model

- A **node** is a folder or a file. A file is an [artifact](../wiki/user-guide/getting-started.md): its bytes, its viewers and its **storage quota** are the artifacts' own, so a file in the drive counts against the person's quota and the same bytes uploaded twice are kept once. The node says where the file sits and who sees it.
- **Who sees a node**: `private` (its owner), `workspace` (everyone in the workspace) or `people` (its owner and the people in `drive_share`, who must be active members of the workspace, up to 50). Only the owner changes a node (rename, move, delete, share). A person never learns that a node they cannot see exists: every refusal is "not found".
- **Sharing a folder shares what is in it**, and what is added to it later takes the folder's visibility and people. Unsharing takes it all back.
- **Names**: 1 to 255 characters, no slash, no control character. A name is one per folder for one person's nodes, whatever its case; another person's folder of the same name is another folder. The tree is at most 32 levels deep, and a folder never goes under itself (checked on every move).
- **Deleting is soft.** A delete hides the node and everything under it and marks them with one moment; **Restore** undoes exactly that delete (what was deleted earlier on its own stays deleted). A node whose folder is gone comes back at the top; one whose name was taken since asks for a rename first. **Delete forever** (only from the trash) removes the nodes and the files nothing else uses. A file in the drive, even in the trash, cannot be removed from Artifacts: the removal answers `IN_USE`.

## API

`GET /api/drive` (`parent`, `q`, `trash=1`; `{ items, nextCursor }`, folders first then by name), `GET /api/drive/:id`, `POST /api/drive/folders`, `POST /api/drive/files?fileName=&parent=` (the raw body, streamed), `PATCH /api/drive/:id`, `POST /api/drive/:id/move`, `POST /api/drive/:id/share`, `DELETE /api/drive/:id`, `POST /api/drive/:id/restore`, `DELETE /api/drive/:id/purge`, `GET /api/drive/:id/content`. The content is served by the same function as an artifact's, with the same headers for untrusted pages and PDFs. Writes need a trusted origin. Every change goes in the activity trail as kind `drive` with its step (`upload`, `write`, `folder`, `rename`, `move`, `delete`, `restore`, `share`, `purge`), never with a file's text, and tells the people who see the node through the live topic `drive`.

## Bots

`zetta:drive` (list, read, write, mkdir, move, rename). A bot acts as the person it works for: it sees what they see and changes only what is theirs. `read` returns the start of a text file as untrusted data. `write` makes a text file (up to 200,000 characters) or replaces the content of the person's file of that name. The approval rules are an artifact path's: on a normal turn a change applies at once; after the bot read outside content (mail, a page, a tool's output) a change waits for a card, while list and read stay allowed. Next to someone else's bot, only list and read go through and every change waits.

## Documents edited together

A text file of the drive (Markdown or text) can be a **document**: its text is a [Yjs](https://yjs.dev) document, so two people typing at once merge character by character instead of overwriting each other. Make one with **New document**, or turn a text file into one with **Edit together** (its text is kept). Code: `modules/drive/docs.ts` (what is kept and who may), `doc-hub.ts` (the live side), the page `/drive/doc/:id`.

- **Who edits.** The owner, and the people the document is shared with as **editors** (`drive_share.role = edit`, chosen per person in Share). Everyone else who sees it reads it live and cannot send a change: their socket is told `READ_ONLY` and nothing is kept.
- **What is kept.** Every accepted edit is one row of `doc_update` (in order, up to 256 KB each); a long run of them (over 200) is folded into one. The text is at most 250 KB. The file's artifact holds the latest text a few seconds after the last edit, so downloads, search and bots read a document like any text file; it counts against the owner's storage. `doc_revision` keeps the text every five minutes while it changes (the last 100), and an editor can put one back, as a new edit: nothing is lost.
- **The socket.** `GET /api/drive/:id/doc/live` (WebSocket; the origin is checked, the person's session decides who they are). The server sends the whole state first, then each edit; a person's cursor and name travel as they are and are kept nowhere (a client drops one it has not heard of for 30 seconds). Each socket may send 20 edits and 30 positions a second. An edit that does not apply, or that would take the text past its limit, is refused for everyone and the sender starts again from the kept text.
- **Several servers.** An accepted edit is written first; to the other servers only its number goes (`NOTIFY` channel `zetta_docs`), and they read it from the database, so an edit of any size reaches them. The hub keeps a document in memory only while someone has it open.
- **Access is checked again** every 30 seconds and whenever the drive changes: a person whose share was taken back, or whose document was deleted, is closed out (`4401`); one whose right changed reconnects with the right they have now (`4402`).
- **Bots.** `zetta:drive write` on a document goes in as an edit on top of the text, changing only what differs, so what people are typing in it is kept.
- **Offline.** What a person types while disconnected stays in their page and goes, as only what the server lacks, when the connection is back.

## Not here

Folders do not give people the right to add to them (a shared folder is read-only for everyone but its owner), there is no history for plain files, and sheets and slides have no editor of their own: open a CSV in the viewer, or ask a bot to make a sheet or a deck.
