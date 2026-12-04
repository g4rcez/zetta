import { appLinks } from "@/components/app-links";
import { isRailTab } from "@/features/studio/studio-tabs";

export type AppLink = (typeof appLinks)[number];
export const linkOf = (label: AppLink["label"]) => appLinks.find((l) => l.label === label)!;

export type PageGroup = { label: string; links: readonly AppLink[] };

/**
 * Every page the sidebar does not show itself (DESIGN.md "Sidebar structure"), grouped by what a person comes to do. "All pages" lists
 * them. Chat and Rooms are the sidebar's own lists and Inbox is the bell. "Build" is last and Simple navigation hides it.
 */
const GROUPS: readonly PageGroup[] = [
  {
    label: "Work",
    links: [linkOf("Tasks"), linkOf("Projects"), linkOf("Routines"), linkOf("Calendar")],
  },
  {
    label: "People",
    links: [linkOf("Bots"), linkOf("Teams"), linkOf("Organization"), linkOf("People")],
  },
  {
    label: "Knowledge",
    links: [linkOf("Memory"), linkOf("Skills"), linkOf("Lessons"), linkOf("Artifacts")],
  },
  { label: "Tools", links: [linkOf("Plugins"), linkOf("Apps"), linkOf("Mail")] },
  { label: "Build", links: [linkOf("Studio"), linkOf("Playground"), linkOf("Computer")] },
];

export const pageGroups = (navMode: "simple" | "full") =>
  navMode === "simple" ? GROUPS.filter((g) => g.label !== "Build") : GROUPS;

/** Whether `link` is the page on screen. */
export function isActive(link: AppLink, pathname: string) {
  const params = "params" in link ? link.params : undefined;
  if (link.to === "/studio") {
    const railTab = pathname.startsWith("/studio/") && isRailTab(pathname.split("/")[2] ?? "");
    return pathname.startsWith("/studio") && !railTab;
  }
  if (params)
    return (
      pathname === `/studio/${params.tab}` ||
      (params.tab === "plugins" && pathname.startsWith("/plugins/"))
    );
  const base = link.to.split("/{")[0]!;
  return pathname === base || pathname.startsWith(`${base}/`);
}
