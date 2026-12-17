# Let a bot use websites or a computer

[Wiki home](../README.md) · [Glossary](../glossary.md)

## Which capability does the task need?

Browser automation lets a bot navigate and act on an authorized website. Computer use lets it interact with an isolated desktop session, including supported applications. Neither gives the bot unrestricted control of the server host or your personal computer.

Ask for a clear outcome using accounts and resources you are allowed to use. Available actions depend on the computer's driver and the bot's engine; an unsupported action is reported as unsupported. A test performs real actions, so use synthetic tasks or explicitly approved targets.

## Choose your browser profile

A profile holds browser state, including login state. It can be dedicated to a bot or explicitly shared among your bots. Sharing a bot definition or moving it into a folder does not share the profile with other users.

If two of your bots need the same shared profile, they take turns rather than both controlling the same login session at once. Reset or revoke is a deliberate operation; resetting a profile can remove login state and needs confirmation.

A login in the server's own browser is not copied into a profile. Sign in inside the profile once, and the login stays until you reset the profile.

## Computers, and what drives them

Studio > Computer lists your persistent Linux computers. When the operator offers more than one driver, each computer shows which tool drives it (Cua or agent-desktop) and you can change that while the computer is stopped; the same screen is what you see over VNC. Create a new computer there with a name and a driver. When the operator offers more than one system, the form also asks for the system (Debian or Ubuntu). Ubuntu computers have a terminal and no browser. Windows and macOS are listed with the reason they are not available. A bot that reads a page gets the same numbered text (`click_element{n}`) with either driver. One difference: the Cua driver refuses an element that is scrolled out of view, so a bot scrolls first; agent-desktop can press a link that is below the fold.

## A phone

When the server can run one, **Studio > Computer** also offers **Android phone** as a system for a new computer. A bot can open apps (by package name, for example `com.android.chrome`), open an address in the phone's browser, tap, swipe, press and hold, go Back or Home, type, and install an APK it published. You watch the phone's screen in its window; press **Take over** to tap and swipe yourself, and **Hand back to bots** when you are done. A phone has no desktop, no keyboard layout and no password filling: you sign in yourself. If the system is missing from the list, the list says why (no KVM, no Linux server, or the image is not built).

## Help with login or another human step

When a bot needs login, MFA, or another human-only action:

1. Open the source-linked attention item and inspect the task and account context.
2. Enter the secure takeover view for your session. Access is bound to you and the correct task; a copied or expired link does not grant control.
3. Let the bot give up input and screen observation before you enter sensitive information. Passwords and codes do not enter retained screenshots, events, chat, or learned knowledge.
4. Complete the human step, then explicitly hand control back or cancel.
5. Return to the same task. Zetta checks the current state before supported continuation; otherwise, it explains the deliberate next attempt and any repeated-effect risk.

Human and bot input do not race: when you take over, the bots pause until you hand back. Closing the view or losing connection is not automatic hand-back or permission to repeat an action. Zetta shows who has control.

## When something fails

A missing backend, revoked session, expired account, or uncertain submitted action is not a reason to fall back to a shared profile or host desktop. Keep completed output, report the blocker, and follow [repair and return](work-and-attention.md).

Cancellation stops the bot's automation; it does not undo a form submission or desktop action that already happened. Downloaded files and retained screenshots remain subject to [privacy and sharing](privacy-and-sharing.md), including safe snapshot publication.
