# Sidebar navigation: research plan

The sidebar lists bots and rooms. Every other destination is in the "All pages" panel, grouped by purpose (Work, People, Knowledge, Tools, Build). The grouping is a hypothesis. This plan tests it with a few people in about one week. The product keeps no page-usage data (no analytics, no recent pages, no visit counts), so we ask people instead.

## Objectives

1. Which destinations do administrators and members use every day, and which can they not find?
2. Do people expect the same groups we chose (Work, People, Knowledge, Tools, Build)?
3. Do people find a page behind "All pages" without help?

## Method

6 to 8 people: 2 administrators and 4 to 6 members of a team workspace. About 40 minutes each, remote, screen shared.

1. **Interview (10 minutes).** "What do you open first? What do you search for? What did you give up looking for?"
2. **Open card sort (15 minutes).** The 24 cards below, each with its page name and a one-line description. People make their own groups and name them. Compare with Work / People / Knowledge / Tools / Build.
3. **First-click test (10 minutes).** The running product for each of the 8 tasks below. Record the first click and the time.
4. **Close (5 minutes).** "Which name would you change? What is missing?"

## Cards (24 destinations)

Inbox, Tasks, Projects, Routines, Calendar, Bots, Rooms, Teams, Organization, People, Memory, Skills, Lessons, Artifacts, Plugins, Apps, Mail, Studio, Playground, Computer, Phone numbers, Voice, Workflows, Server settings.

## First-click tasks (8)

1. Connect WhatsApp.
2. Find what a bot remembers.
3. Invite a colleague.
4. Check an approval waiting for you.
5. Change the speech settings.
6. Create a routine.
7. See all rooms.
8. Open the phone numbers page.

## Success measures

- The first click is correct on at least 80% of the tasks.
- The median time to reach a page is under 5 seconds.
- No destination is placed under another heading by three or more people in the card sort.
- Clicks to reach any grouped destination: 2 (All pages, then the link). A bot or a room: 1 or 2. The browser script `scripts/e2e/sidebar.ts` checks this.

## Deliverables

- A one-page synthesis before the grouping is frozen: themes, quotes, and the changes to section names or membership. Section names are one-line changes (`apps/web/src/components/sidebar-pages.ts`).
- The raw card-sort table and the first-click results, without names (use participant numbers).
- Not covered here: screen-reader use. A person with VoiceOver should read each section as a named list and walk the rows with the arrow keys.
