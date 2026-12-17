# Review a video or a picture with a bot

[Wiki home](../README.md) · [Glossary](../glossary.md)

## What a review is

A review is a video or a picture that you and a bot go over together. You pin notes to a moment of the video or a spot of the picture, the bot fixes them and adds the next **version**, and you decide: approve it, or ask for changes. The file itself stays in Artifacts; **Reviews** keeps the notes, the versions and the decision.

A review is yours, like the files in Artifacts. Nobody else in the workspace sees it.

## Start a review

- **From a file you have.** Open **Reviews** and choose **Upload a file**. Pick a video or a picture (up to 500 MB, counted against your Artifacts storage). The review opens when the upload ends.
- **From a bot.** Ask the bot to publish a video or picture and open a review of it. It does that with `zetta:review`, and you get a card in your Inbox: **Approve** or **Ask for changes**.

## Add notes

- **A moment of a video.** Start typing a note: it is pinned to the moment the video was at. Click the picture instead to pin it to a spot at that moment, or drag to mark an area.
- **A spot or an area of a picture.** Click to pin a note to a spot, or drag to mark an area.
- **The whole file.** Type a note with the position removed.

The note's number is the number on its pin. A mark on the strip under a video is a note at that second: click it to go there. Keys on the player (click the video once to give it focus): **Space** plays or pauses, **J** and **L** go a second back or on, the arrow keys step a frame (a second with **Shift**), and **M** mutes.

Mark a note **Resolved** once it is dealt with; **Open again** brings it back. You can show every note, the open ones or the resolved ones, and the choice is in the address.

## Versions

A bot adds a corrected file as the next version with a line on what changed. You can add one yourself with **Add a new version** (it must be the same kind of file). Each version has its own notes. The newest is shown first; the others are one click away, and the address keeps the one you were on. A review that was approved, or sent back, waits again when a new version arrives.

## Decide

- **Approve** closes the review as it is.
- **Ask for changes** closes the card and tells the bot that made the file, in the chat the file came from, what the open notes say. If the review is linked to a task, the task goes back to work. The review waits for the next version.

A review you delete takes its versions and notes with it. Its files stay in Artifacts. A file that a review uses cannot be deleted from Artifacts until the review is deleted.
