import { appLinks } from "@/components/app-links";
import { isRailTab } from "@/features/studio/studio-tabs";

export type AppLink = (typeof appLinks)[number];
export const linkOf = (id: AppLink["id"]) => appLinks.find((l) => l.id === id)!;

export type PageGroupId = "work" | "people" | "knowledge" | "tools" | "build";
export type PageGroup = {
  id: PageGroupId;
  labelKey: `shell:linkGroups.${PageGroupId}`;
  links: readonly AppLink[];
};

/**
 * Every page the sidebar does not show itself (DESIGN.md "Sidebar structure"), grouped by what a person comes to do. "All pages" lists
 * them. Chat and Rooms are the sidebar's own lists and Inbox is the bell. "Build" is last and Simple navigation hides it.
 */
const GROUPS: readonly PageGroup[] = [
  {
    id: "work",
    labelKey: "shell:linkGroups.work",
    links: [
      linkOf("tasks"),
      linkOf("projects"),
      linkOf("reviews"),
      linkOf("portals"),
      linkOf("routines"),
      linkOf("calendar"),
    ],
  },
  {
    id: "people",
    labelKey: "shell:linkGroups.people",
    links: [linkOf("bots"), linkOf("teams"), linkOf("organization"), linkOf("people")],
  },
  {
    id: "knowledge",
    labelKey: "shell:linkGroups.knowledge",
    links: [
      linkOf("memory"),
      linkOf("skills"),
      linkOf("lessons"),
      linkOf("artifacts"),
      linkOf("drive"),
    ],
  },
  {
    id: "tools",
    labelKey: "shell:linkGroups.tools",
    links: [
      linkOf("plugins"),
      linkOf("apps"),
      linkOf("connected-apps"),
      linkOf("mail"),
      linkOf("ai-limits"),
      linkOf("usage"),
      linkOf("server"),
    ],
  },
  {
    id: "build",
    labelKey: "shell:linkGroups.build",
    links: [linkOf("studio"), linkOf("playground"), linkOf("computer"), linkOf("canvas")],
  },
];

/** A page only for whoever runs the server (the Server page). */
export const isAdminOnly = (link: AppLink) => "adminOnly" in link && link.adminOnly === true;

/** The groups of the "All pages" launcher; the pages for the administrator are listed for the administrator only. */
export const pageGroups = (navMode: "simple" | "full", admin = false): readonly PageGroup[] =>
  (navMode === "simple" ? GROUPS.filter((g) => g.id !== "build") : GROUPS).map((g) => ({
    ...g,
    links: g.links.filter((l) => admin || !isAdminOnly(l)),
  }));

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
