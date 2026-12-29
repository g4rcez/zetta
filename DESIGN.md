---
name: Zetta
description: A chat-first workspace for bots, in the Linear manner: cool neutrals, one emerald signal, amber only when a person is needed, 7:1 text contrast in every theme.
colors:
  sidebar: "#F3F3F5"
  background: "#FBFBFC"
  card: "#FFFFFF"
  popover: "#FFFFFF"
  secondary: "#F0F0F3"
  muted: "#F0F0F3"
  accent: "#EDEDF0"
  foreground: "#18181B"
  muted-foreground: "#4A4A52"
  border: "#E2E2E6"
  input: "#8A8A93"
  primary: "#015A45"
  primary-foreground: "#FFFFFF"
  ring: "#015A45"
  attention: "#F0A63A"
  attention-foreground: "#2B1A00"
  warn: "#6A4100"
  success: "#1A4F18"
  info: "#16457E"
  destructive: "#8A1818"
  status-foreground: "#FFFFFF"
  sidebar-dark: "#09090B"
  background-dark: "#0F0F11"
  card-dark: "#141417"
  popover-dark: "#1A1A1E"
  secondary-dark: "#1C1C20"
  muted-dark: "#1C1C20"
  accent-dark: "#26262B"
  foreground-dark: "#EDEDF0"
  muted-foreground-dark: "#B4B4BC"
  border-dark: "#26262B"
  input-dark: "#6E6E78"
  primary-dark: "#47C7A1"
  primary-foreground-dark: "#09090B"
  ring-dark: "#47C7A1"
  attention-dark: "#F5B455"
  attention-foreground-dark: "#1F1300"
  warn-dark: "#F5B455"
  success-dark: "#8FD98A"
  info-dark: "#8DB8F2"
  destructive-dark: "#FF9C94"
  status-foreground-dark: "#09090B"
typography:
  headline:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "24px"
    lineHeight: "32px"
    fontWeight: 600
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "16px"
    lineHeight: "24px"
    fontWeight: 500
  body:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "14px"
    lineHeight: "20px"
    fontWeight: 400
  label:
    fontFamily: "Geist Variable, sans-serif"
    fontSize: "12px"
    lineHeight: "16px"
    fontWeight: 500
  code:
    fontFamily: "Geist Mono Variable, monospace"
    fontSize: "12px"
    lineHeight: "20px"
    fontWeight: 400
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  2xl: "16px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-secondary:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  button-ghost:
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 8px"
  icon-button:
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.md}"
    size: "28px"
  input:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "32px"
    padding: "0 12px"
  sidebar-row:
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    height: "28px"
    padding: "0 8px"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "16px"
  composer:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.xl}"
    padding: "12px"
  badge:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.sm}"
    height: "20px"
    padding: "0 8px"
  attention-badge:
    backgroundColor: "{colors.attention}"
    textColor: "{colors.attention-foreground}"
    rounded: "{rounded.sm}"
    height: "20px"
    padding: "0 6px"
---

# Design System: Zetta

## Overview

**Creative North Star: "Talk to the right bot, in the right chat."**

Zetta is a chat workspace for bots. It works like Slack, with one change: each bot has many chats. A user starts a new chat for each intention, so the bot keeps a clean context and the user can find the work again. The chief is the first bot; the other bots follow in the order that the user sets.

The visual reference is Linear: a quiet gray ground, one content panel, dense rows, fast keyboard paths, and no decoration. The interface stays still while bots work. Two colors speak: emerald marks what the user can act on or has selected, and amber marks the places where a person is needed.

**Key Characteristics:**

- Cool, low-chroma neutrals in light and dark themes. One emerald signal. Amber only for attention.
- WCAG 2.2 AA, with AAA color contrast: every text and background pair is 7:1 or more (PRODUCT.md). Non-text indicators (focus rings, checkbox, radio and switch borders, icons that carry meaning) are 3:1 or more. Text-field borders are soft at rest (`--field`, a step from `--border` toward `--input`); the field is found by its shape and fill, and focus brings the 3:1 `--ring`. Floating layers (menus, dropdowns, popovers, tooltips) use the `--border` hairline and a shadow. Focus rings are always visible.
- All sizes and spaces are even pixel values on a 4px grid. Base text is 14px.
- Flat at rest. Depth comes from surface tone and 1px borders; only floating layers have shadows.
- Every color comes from a semantic token. A new color scheme is a new set of values for the same tokens.

## Theming and tokens

The token names are fixed. Do not add tokens; change values.

- **Source of values:** `packages/ui/src/styles/globals.css` holds the app tokens for `:root` (light) and `.dark`. `apps/web/src/index.css` maps them to the `--var-*` tokens of `@g4rcez/components` and sets the status values (`--var-color-success`, `-info`, `-warn`, `-danger`, each with `-foreground`).
- **Color themes:** light is `:root`, dark is `.dark`. Six more live in `apps/web/src/themes.css`, one `:root[data-theme="<name>"]` block each: Darcula, Darcula Light (light base), Catppuccin, Tokyo Night, One Dark and Nord (dark base). Their hues come from the original schemes; lightness moves until the block passes the contrast table below, and `tokens.test.ts` runs every block. A new theme is one more block, plus its entry in `features/preferences/theme.ts` and `THEMES` in `packages/db`.
- **Choice and main color:** the theme and the main color are account preferences (`theme`, `primaryColor`). A chosen main color replaces `--primary` and `--primary-foreground` for any theme, and may fall under 7:1: Preferences warns when it is under 5:1 on the theme's grounds. The shipped themes keep 7:1.
- **Components** use Tailwind token classes (`bg-background`, `text-muted-foreground`, `border-border`, `bg-attention`, `text-warn`) or `var(--token)`. Never raw hex, never Tailwind palette colors (`emerald-600`, `zinc-800`), never `--var-*` outside the bridge in `index.css`.
- **Mirrors:** `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground`, `--sidebar-foreground` and `--sidebar-accent-foreground` equal `--foreground`. `--sidebar-primary` and `--sidebar-ring` equal `--primary`. `--sidebar-accent` equals `--accent`. `--sidebar-border` equals `--border`. `--ring` equals `--primary`.
- **Charts:** `--chart-1` to `--chart-5` are, in order, the values of primary, info, warn, destructive and muted-foreground for the same theme. Every series passes 3:1 against the chart ground.

## Colors

Values are sRGB hex so that contrast is directly measurable.

### Surfaces

| Token                     | Light     | Dark      | Use                                                                                                                      |
| ------------------------- | --------- | --------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--sidebar`               | `#F3F3F5` | `#09090B` | App ground: the sidebar and the frame around the content panel                                                           |
| `--background`            | `#FBFBFC` | `#0F0F11` | The content panel (chat, lists, pages)                                                                                   |
| `--card`                  | `#FFFFFF` | `#141417` | Cards, composer, inputs                                                                                                  |
| `--popover`               | `#FFFFFF` | `#1A1A1E` | Menus, popovers, command palette, dialogs                                                                                |
| `--muted` / `--secondary` | `#F0F0F3` | `#1C1C20` | Quiet fills: code, badges, secondary buttons                                                                             |
| `--accent`                | `#EDEDF0` | `#26262B` | Hover and the selected sidebar row                                                                                       |
| `--border`                | `#E2E2E6` | `#26262B` | Hairlines and panel edges (decorative)                                                                                   |
| `--input`                 | `#8A8A93` | `#6E6E78` | Borders of checkboxes, radios and switch tracks (3:1 or more)                                                            |
| `--field`                 | derived   | derived   | Text-field and field-like button border: 38% `--input` mixed into `--border` (soft at rest; focus adds the 3:1 `--ring`) |

### Text

| Token                | Light     | Dark      | Use                                                    |
| -------------------- | --------- | --------- | ------------------------------------------------------ |
| `--foreground`       | `#18181B` | `#EDEDF0` | Main text and icons                                    |
| `--muted-foreground` | `#4A4A52` | `#B4B4BC` | Secondary text, timestamps, placeholders, group labels |

There is no third, lighter text tone. A lighter gray cannot meet 7:1, so hierarchy comes from size, weight and position.

### Primary: emerald

| Token                  | Light     | Dark      |
| ---------------------- | --------- | --------- |
| `--primary`            | `#015A45` | `#47C7A1` |
| `--primary-foreground` | `#FFFFFF` | `#09090B` |

Brand emerald is `#29A383` (light) and `#27B08B` (dark). The token values are the same hue, darker in light mode and lighter in dark mode, until they pass 7:1. Use: the primary button, links, the focus ring, checked controls, the selected icon in the sidebar, the send button, and text selection (35% mix).

### Attention and status

| Token                                | Light     | Dark      | Use                                                  |
| ------------------------------------ | --------- | --------- | ---------------------------------------------------- |
| `--attention`                        | `#F0A63A` | `#F5B455` | Fill of the "needs you" badge and dot                |
| `--attention-foreground`             | `#2B1A00` | `#1F1300` | Text on `--attention`                                |
| `warn` (`--var-color-warn`)          | `#6A4100` | `#F5B455` | Attention as text, on a 10% tint                     |
| `success`                            | `#1A4F18` | `#8FD98A` | Completed                                            |
| `info`                               | `#16457E` | `#8DB8F2` | Informational                                        |
| `destructive` (`--var-color-danger`) | `#8A1818` | `#FF9C94` | Failed, blocked, destructive actions, invalid fields |
| status `-foreground`                 | `#FFFFFF` | `#09090B` | Text on a solid status fill                          |

Success is a yellow-green (hue about 140), so it does not read as emerald. Status color never works alone: it comes with an icon or a word.

### Contrast table (the acceptance test)

A theme passes when all these pairs pass. The current values pass. The lowest text pair is 7.05:1 (light primary on `--accent`).

- 7:1 or more: `--foreground`, `--muted-foreground` and `--primary` on `--sidebar`, `--background`, `--card`, `--popover`, `--muted` and `--accent`.
- 7:1 or more: `--primary-foreground` on `--primary`; `--attention-foreground` on `--attention`; each status `-foreground` on its status fill.
- 7:1 or more: warn, success, info and destructive as text on `--background`, `--card`, `--sidebar` and on their own 10% tint.
- 3:1 or more: `--input` (checkbox, radio, switch) and `--ring` on `--background`, `--card` and `--sidebar`.

### Named Rules

**The One Signal Rule.** Emerald marks the thing to act on or the selected thing. It never decorates, and it never means "success".

**The Attention Rule.** Amber means "a person is needed" and nothing else. It is the loudest thing on screen.

**The Tint Not Fill Rule.** Failed and blocked states are a 10% tint with colored text and an icon, never a solid fill, so a failure does not out-shout a request for the user.

## Typography

**Family:** Geist Variable for all text. Geist Mono Variable only for code, keyboard shortcuts and identifiers. No third family, no serif.

| Role        | Size / line    | Weight | Use                                                |
| ----------- | -------------- | ------ | -------------------------------------------------- |
| Headline    | 24 / 32px      | 600    | Page title (`h1`), one per page                    |
| Title       | 16 / 24px      | 500    | Section title (`h2`), chat title, dialog title     |
| Body        | 14 / 20px      | 400    | Default UI text and chat messages (the base token) |
| Body strong | 14 / 20px      | 500    | Sidebar rows, author names, buttons                |
| Label       | 12 / 16px      | 500    | Group labels, badges, timestamps, helper text      |
| Code        | 12 / 20px mono | 400    | Code blocks, inline code, keycaps                  |

- The base text size is 14px: `body` in `globals.css` and `--var-fontsize` in `index.css` are both 14px (0.875rem). Chat text is also 14px.
- Group labels in the sidebar are sentence case, sans, 12px, `--muted-foreground`. No uppercase mono labels.
- Use `tabular-nums` for counts, times and sizes. Use `text-balance` on headings and `text-pretty` on long text.
- No text below 12px.

### Reading

Long text has a size the person chooses: Small, Medium (default) or Large (Preferences → Display, or the account menu). The values are tokens in `apps/web/src/index.css`; text size / line height in px:

| Text size | Chat    | Documents |
| --------- | ------- | --------- |
| Small     | 13 / 18 | 15 / 25   |
| Medium    | 14 / 20 | 16 / 27   |
| Large     | 16 / 24 | 18 / 30   |

- **Chat.** Messages fill the panel (see "Shell"), with no measure. Code stays two pixels under the text, never below 12px.
- **Documents** (a Markdown artifact, class `reading`). One centered column at the measure, `--measure` (72ch), with no card around it. Headings step 1.6 / 1.3 / 1.1em with more air above than below.
- **Reading aids** (artifact panel and artifact page). "N min read" (230 words a minute) beside the kind, hidden when the view is under 32rem; a 2px progress bar at the top of the view; with 3 or more headings (levels 1 to 3), an outline. The outline is a rail beside the column when the view is 60rem or wider, and a "Contents" menu below that. The heading being read is marked.

## Layout

### Shell

```
┌ sidebar 224px ───────┬ content panel (--background) ──────────────────┬ context panel 360px ┐
│ ◆ Workspace ⇕  🔔  +  │ header 48px: Bot › Chat title ⌄        ⋯  ◫    │ (on demand)         │
│ [⌕ Search          ] │                                                │ thread / bot /      │
│ [ Bots   |  Rooms  ] │ messages (full panel width)                    │ files               │
│ ◉ Chief       5m ago │                                                │                     │
│   Brief is ready     │                                                │                     │
│ ◉ Writer      1h ago │ ┌ composer (--card, 12px radius) ───────────┐ │                     │
│   Draft two is up    │ │ Message Writer…                        ⏎  │ │                     │
│                      │ └───────────────────────────────────────────┘ │                     │
│ ▦ All pages          │                                                │                     │
│ (A) Account      ⇕   │                                                │                     │
└──────────────────────┴────────────────────────────────────────────────┴─────────────────────┘
```

- **Ground and panel.** The sidebar and the frame use `--sidebar`. The content sits in one panel on `--background`, inset by 8px, with a 1px `--border` edge and a 12px radius. On screens below 768px the panel fills the screen with no inset.
- **One sidebar.** 224px by default; the user drags its edge (or uses the arrow keys on it) between 192 and 360px. It collapses to a 56px rail: the top row, the bot avatars, Rooms, All pages and the expand button, with the attention dots kept. Width, collapsed state and side are saved per user (`user_preference`). The sidebar is on the left by default, or on the right (Preferences → Display): the frame is laid out in reverse (the sidebar stays first in the DOM, so the tab order does not change), the resize edge, the rail tooltips and the theme and account menus open toward the page, and the phone sheet slides in from the same side. Below 768px it is a sheet that opens from a 48px top bar.
- **Where it lives.** `AppShell` (`apps/web/src/components/app-shell.tsx`) wraps every in-app page in the signed-in layout; pages never draw their own sidebar or list column.
- **Context panel.** 360px, on the right, opened on demand for thread replies, bot details and the chat's files. It is not a permanent column. Below 1024px it is a sheet.
- **Spacing.** A 4px grid with even values only: 4, 8, 12, 16, 24, 32, 48. 16px is the standard padding of a card and of the panel; 8px separates related controls; 4px separates a row's icon from its text.
- **Alignment.** Center an icon, avatar or button only against one or two lines. Beside a taller block it goes at the top, level with the first line. The buttons of a card with several lines go in a row under the content, at the right, with the main action last. Label and value pairs are a two-column `dl`.
- **Narrow panels.** The sidebar takes 224px, so the panel is much narrower than the window. A second side menu inside a page starts at `lg`. A row of fields inside a panel takes its columns from the panel (`@container`, `@2xl:`), not from the window (`md:`).
- **Sizes.** Sidebar conversation rows 58px, footer rows 36px, other sidebar rows 28px. Buttons and inputs 32px. Icon buttons 28px (the 24px AA target minimum is met). Header 48px. On a phone the top bar's menu button is 44px with a 24px icon, and the chat keeps 8px at each side instead of 16px. Message text fills the panel.
- **Chat safe space.** One side gutter, `--chat-gutter`: 16px in a narrow panel, growing to 32px in a wide one, shared by the header, message rows and composer (classes `chat-gutter`, `chat-gutter-body`, `chat-gutter-header`; never a fixed `px-*` on those). A message row has 6px above and below, and the first row of an author 12px above after an 8px space; its hover highlight spans the panel. An 8px band under the header and above the composer stays clear of scrolled text.
- Full-height layouts use `h-dvh`, not `h-screen`. Fixed elements respect `safe-area-inset`.

### Sidebar structure

The sidebar is for talking to bots. One layout, solo or team. It lists conversations, not pages.

From top to bottom:

1. **Top row.** The Zetta mark (the Overview page, named "Zetta overview"), the workspace switcher, the Inbox bell (amber count, "Inbox, N unread") and one `+` (new chat with the open bot or the chief, new bot, new room).
2. **Search.** One field over the open list ("Search bots" / "Search rooms"). A polite live region says "N matches". With no match it offers "Search everything" (the command palette, also `⌘K`). The text is local and transient.
3. **Bots | Rooms.** Two tabs (`role="tablist"`, ←/→). The tab follows the page: a room page shows Rooms, anything else Bots; a click switches. The Rooms tab carries an amber dot while a room needs the person.
4. **The list** (a `nav` named by the tab, the only part that scrolls).
   - **Bots:** every bot, never a part of them: the chief, then the pinned bots ("Pin to top" in a row's menu, or the pin on the Bots page), then the ones placed by hand, then the latest active.
   - **Rooms:** the user's rooms in their order (drag, or `Alt+↑`/`Alt+↓`), team rooms not yet started, "All rooms" and `+`. **Bot issues** (the Chief's help and permission rooms) appears under them only when there are some, closed until opened.
5. **Footer.** The update mark (administrator, only when behind), **All pages** with the **Collapse sidebar** button at its side, and the account. The account menu holds Pause or Resume agents. Theme lives in Preferences. In the rail the same button reads **Expand sidebar**; the phone sheet has none. While agents are paused the page shows the banner with "Resume agents".

**Conversation row.** A 38px picture (a bot's avatar; two member avatars for a room), the name and the time of the last activity, then one line: what the bot is doing while it works (spinner), else the last message ("You: …" for the person's own; in a room, the author's name first). The needs-you count or room signal ends the line. No status dot on an available bot: only error, pending and offline show one.

**All pages.** A panel with every other destination, in two columns under static headings: **Work** (Tasks, Projects, Routines, Calendar), **People** (Bots, Teams, Organization, People), **Knowledge** (Memory, Skills, Lessons, Artifacts), **Tools** (Plugins, Apps, Mail, AI limits), **Build** (Studio, Playground, Computer; hidden in Simple navigation, `user_preference.nav_mode`). Routines shows its unread runs. It closes on a pick. A new page goes into one of these groups (`components/sidebar-pages.ts`), never into the sidebar itself.

Keyboard: Tab goes through the top row, the search, the tabs, the rows and the footer. In the list `↑`, `↓`, `Home` and `End` move between rows. The research plan in `docs/research/sidebar-navigation.md` tests the structure.

### Sidebar order

- Bots and rooms are dragged into order with `Reorder.Group` and `SortableRow` (`features/chat/sortable-row.tsx`) from `motion`, with `layout` animation so the other rows move aside; the list scrolls by itself when the dragged row nears an edge. A drag does not open the row.
- A mouse or pen drags. A finger scrolls the list: touch screens do not reorder.
- Bots: the chief stays first. Pinned bots are reordered among themselves, and so are the others; a thin line separates the two.
- Keyboard alternative (required, WCAG 2.5.7): "Move up" and "Move down" in the row menu, and `Alt+↑` / `Alt+↓` on a focused row. A polite live region says the new position ("Writer moved to position 3 of 7").
- Nothing moves while a search narrows the list.
- The order is saved per user on the server (`user_preference.bot_order`, `sidebar_bots` for the pinned ones, `room_order`, through `PATCH /api/preferences`), so it is the same on every device. Until a bot is moved, the others sort by latest activity; moving one fixes the order of them all, and a bot added later goes after them.

## Motion

Motion uses `motion` (`motion/react`). It confirms a cause; it never decorates.

- **Durations:** 150ms for hover and press feedback (`--duration-fast`), 180ms for a swap of content (`--duration-base`), 200ms for panels and sheets. Exits are faster than entries. Nothing that answers an input takes more than 200ms.
- **Tokens:** `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--duration-fast`, `--duration-base` live in `apps/web/src/index.css`.
- **Reorder:** a spring (stiffness about 600, damping about 40) on `layout`. The dragged row lifts with a Float shadow while it is dragged.
- **Expand / collapse:** a list that opens ("Bot issues") appears at once; only its caret turns. Do not animate `height`.
- **Only `transform` and `opacity`.** Never animate width, height, top, left, margin or padding.
- **Reduced motion:** with `prefers-reduced-motion`, layout changes are instant and only opacity fades remain; the loading pulse and theme icon swap do nothing at all (`motion-reduce:` variants and a media query).

## Elevation & Depth

Flat at rest. Surfaces separate by tone (`--sidebar` → `--background` → `--card` → `--popover`) and by 1px `--border` lines.

- **Float:** menus, popovers, command palette and the row that is being dragged. A small shadow plus a 1px `--border`.
- **Sheet:** sheets and dialogs. A larger shadow over a 60% black overlay.

**The Flat-At-Rest Rule.** Cards, lists, rows and panels have no shadow.

## Shapes

`--radius` is 8px. The scale is sm 4px, md 6px, lg 8px, xl 12px, 2xl 16px.

- md (6px): buttons, inputs, sidebar rows, menu items.
- lg (8px): cards, popovers, menus, code blocks.
- xl (12px): the content panel, the composer, dialogs.
- sm (4px): badges, inline code, keycaps.
- Avatars of people are circles. Avatars of bots are the bot's own art (a preset shape or character, or an image), so the two read differently.
- **Avatar art is exempt** (user decision, 2026-11-01): bot avatar art, presets and uploaded images alike, is identity content. Its gradients, small shadow and own colors sit outside the token, gradient and Flat-At-Rest rules; everything drawn around an avatar still follows them.
- **The Zetta mark** is the chief's robot art on purpose: the chief is named "Zetta" by default (user decision, 2026-11-01), so home and the chief read as one. The user can rename the chief.
- **Logo tile:** at avatar and mark sizes (≤ 36px) the robot keeps the logo's own contrast on either ground (`<Logo tile />`). On the light theme its light face would vanish against the light sidebar, so it sits at 80% on a tile of the logo's ink (`--logo-ink`, `#2b3440`): rounded square for the mark, circle or rounded square for the chief's avatar like other bot art. On the dark theme the face already stands out (16.7:1 on `#09090B`), so the tile is clear and the robot fills it. Large illustrations (sign-in, onboarding) keep the bare robot.

## Components

### Buttons

- **Primary:** `--primary` fill, `--primary-foreground` text, 32px, 12px side padding, md radius. One per view.
- **Secondary:** `--card` fill, 1px `--field` border, `--foreground` text.
- **Ghost:** no fill; `--accent` fill on hover.
- **Destructive:** destructive 10% tint with destructive text; a confirmation dialog comes before any action that cannot be undone.
- **Focus:** 2px `--ring` outline with 2px offset. **Press:** no movement. **Disabled:** 50% opacity, `cursor: not-allowed`, and the `disabled` attribute.

### Inputs

- 32px, md radius, `--card` fill, 1px `--field` border. Focus: `--ring` border and a 1px `--ring` ring. Error: destructive border, an icon, and a message below the field linked with `aria-describedby`.
- Placeholder text uses `--muted-foreground` and is never the only label.

### Sidebar rows

- Conversation rows (bots, rooms): 58px, 12px radius, 10px side padding, 38px picture, 14px medium name, 13px muted second line, 12px time.
- Hover and selected: `--accent` fill (hover lighter), `aria-current="page"` on the selected one. No side stripes.
- Status at the end of the second line: the amber needs-you count on a bot; on a room an amber dot, a spinner, an hourglass or a pause mark. A row with unread items has 600 weight. Each state also has a text name for screen readers.
- Row actions (new chat, `⋯`) take the time's place on hover and keyboard focus; touch screens do not show them.

### Chat

- **Header:** "Bot › Chat title ⌄ ⋯". The bot name is 14px muted and links to its settings; the chat title is in the Title style. The title opens the chat switcher, a combobox: a search field, "Chats" / "Archived" views, the matching chats (↑/↓ and Enter; the open one checked), and "New chat". An archived chat comes back when opened. `⋯` renames, archives or deletes the open chat (with Undo). The tooltip never shows the harness or model.
- **Context panel:** 360px on the right; an open thread takes it, otherwise "Details" (the bot, its status and description, Bot settings, and the files in this chat). It arrives with a 200ms fade and 8px shift.
- **Messages:** flat rows, not bubbles. A 32px avatar, then name and time on one line (time in Label style), then the body. Consecutive messages from one author within five minutes group under one header.
- **Message toolbar:** on hover or keyboard focus, four buttons at the row's top right: Add reaction, Open thread (not inside a thread), Quote (where the page can quote) and `⋯`. The `⋯` menu holds the rest: Good answer and Bad answer (a bad one then offers a note), Pin, Copy, Listen, Edit (the person's own messages) and Save to memory. A new message action goes in the menu, not in the toolbar. A screen that cannot hover has one "More" button on each message, whose menu also holds Quote, Open thread and React.
- **Reactions:** chips under the message (emoji and count, yours outlined), followed by a small "add reaction" chip that opens the picker. The picker is laid out as Slack's: category tabs (the open one underlined), search, "Frequently used" (this device's most picked, filled with common ones), then every category.
- **Reply reference:** a message that quotes another (Reply in a channel or a room) starts with one line above its header: a curved connector leaving the avatar column, the quoted author's 16px avatar and name, and the first words of the quoted message on a single truncated line. A click goes to the original. A quoted message never groups under the previous one, so its header is always there.
- **Mermaid:** a ```mermaid block in a reply, a task or a memory page is drawn as an SVG by Pele (loaded on first use), inside a bordered figure that scrolls sideways when wide. Its colors come from the theme (`--pele-*` in `index.css`). While a reply streams, and when a diagram cannot be drawn, the code shows as text, with the error and its line under it.
- **Polls:** a Poll tool in the composer turns the box's text into the question and shows the options above it (two to ten short fields, "One choice" or "Several choices"); it sends only with a question and two different options. A bot makes one with a `poll` block in its reply. A poll is a card under its message: the question, one button per option with a bar for its share, the count, a check on the ones you picked, and the faces of the bots that voted. A click votes; a click on your pick takes the vote back; a closed poll keeps its results and takes no clicks. A message that is only a poll shows just the card. Bots read the poll with its message id and option ids in the conversation, and vote with the same block.
- **Pinned messages:** Pin in a message's `⋯` menu (Unpin on a pinned one, with a small filled pin beside its time). The pins show in a bar above the log, which does not scroll: the newest pin on one line (author and first words), a count ("3 pins") that opens the whole list with an Unpin on each, and a single pin has its Unpin right in the bar. A click goes to the message when it is loaded. At most 50 per conversation; anyone who can read the conversation may pin; chats and rooms alike.
- **Read receipts:** beside a person's name, once a bot has picked the message up (a follow-up message with no name line shows it right after its text; never on a line of its own), a check and the 14px faces of the bots that did (at most four, then "+N"); hover, focus or tap names them ("Read by Dev and Ana"). A bot has picked a message up when its reply or its room turn has started, and nothing shows before that. Nothing is stored for it: the server works it out from the rows the answers leave.
- **Room progress:** under a room's header, a thin bar with the percent, the lead's short note, and the lead's 16px avatar and name with how long ago it said so ("Tests written, review next · Chief · 5m ago"). The lead (the bot that opened the room, or the Chief of a room the person opened) reports it with the `progress` action; members do not. It is hidden until the first report, and a resolved room reads 100% in the success tone. In the sidebar a room with a report has a 2px line at the foot of its row, and the percent is in the row's tooltip.
- **Bot work:** one quiet line above the reply, closed by default. While the bot works it names what the bot is doing now, with a live clock ("Running notion · search · 12s", or "Step 2 of 4 · 12s" for a plan). When the run ends it reads "Worked · 6 steps · 42s". A click opens the list of steps with done, running and failed icons.
- **Needs you:** shown today by the amber counts in the sidebar and Inbox. Planned: an inline card in the chat with an attention 10% tint, the question, and its actions.
- **Actions of a run:** the action notes at the end of a reply ("Used …", "Published …") fold into one "N actions" line that expands to the list.
- **Composer:** `--card`, xl radius, 1px `--border`, as wide as the messages; a formatting row (bold, italic, code, link, preview) above a text area that grows to 40% of the panel height; a toolbar with attach and mention on the left and the send button (`--primary`, 28px circle) on the right. `Enter` sends, `Shift+Enter` adds a new line.
- **Code:** `.chat-code` with lg radius on an 8% `--foreground` mix, mono 12px, and a 28px copy button that is always visible at 85% opacity and full on hover and on focus. Inline code uses sm radius on a 6% `--foreground` mix with a 1px `--border`.

### Badges

- 20px, sm radius, 12px medium text, 8px side padding (6px for the attention count in the sidebar). Neutral: `--muted` with `--foreground`. Attention: `--attention` with `--attention-foreground`. Status: 10% tint with status text and an icon.

### Icons

- An icon that carries meaning and has no visible title next to it (for example "Pinned", "Chief", "Paused") shows its name in a tooltip: use `IconHint` from `@/components/icon-hint` (the `@g4rcez/components` Tooltip). It opens on hover, on keyboard focus and on tap; Escape closes it. The `aria-label` stays on the trigger, so the screen reader name is the same.
- The trigger is a `<span tabIndex={0} role="img">` with the name in `aria-label` and the tooltip as its `aria-describedby`. It does no action, so it has no `aria-expanded`. The hit area is at least 24x24px (WCAG 2.5.8). It keeps the 2px `--ring` focus outline.
- **Exception:** a decorative icon next to visible text (`aria-hidden="true"`) needs no tooltip.
- **Never nest it** in a link or a button: a focusable trigger inside one is invalid (WCAG 4.1.2). Keep the `aria-label` there and let the row's own label and tooltip carry the meaning.
- An icon-only button that acts on click uses `ActionHint` from `@/components/action-hint` + `aria-label`. It opens on hover (200ms, the library's delay) and on keyboard focus, and a click closes it. It adds no wrapper element, so the trigger can also be a `Menu` or `Dropdown` trigger.

### Empty, loading and error states

- Empty: one sentence that says what goes here and one action. No illustration.
- Loading: skeleton rows in `--muted` for content; a spinner only inside buttons.
- Error: next to where the action happened, with the cause and a retry.

## Do's and Don'ts

### Do:

- **Do** use only the semantic tokens; change token values, never add tokens.
- **Do** check every new theme or color change against the contrast table (7:1 text, 3:1 non-text).
- **Do** use even pixel values on the 4px grid, with 14px base text.
- **Do** keep emerald for actions and selection, and amber for "a person is needed".
- **Do** give every drag a keyboard alternative and every icon-only button an `aria-label`.
- **Do** use TanStack Router `<Link>` for in-app navigation (see CLAUDE.md).
- **Do** use the shared `@zetta/ui` and `@g4rcez/components` primitives before you build new ones.

### Don't:

- **Don't** use raw hex, Tailwind palette colors or `--var-*` tokens in components.
- **Don't** add a lighter third text gray, a second accent hue, or a gradient.
- **Don't** put shadows on cards, lists or panels, or side stripes on rows.
- **Don't** use uppercase mono labels, text below 12px, or odd pixel values.
- **Don't** copy Linear's or any competitor's logo, text, illustrations or exact layouts.
- **Don't** show technical words (harness, MCP, hook) in default views.
- **Don't** let color alone carry a state; add an icon or a word.
