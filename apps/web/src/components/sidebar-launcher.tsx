import { Tag } from "@g4rcez/components/tag";
import { Link, useRouterState } from "@tanstack/react-router";
import { HardDrivesIcon, ScanIcon, SquaresFourIcon } from "@phosphor-icons/react";
import { useId, useState } from "react";

import { cn } from "@zetta/ui/lib/utils";
import { ActionHint } from "@/components/action-hint";
import { railRow, railRowActive } from "@/components/rail-row";
import { isActive, pageGroups, type AppLink, type PageGroup } from "@/components/sidebar-pages";
import { sidebarFooterRow, sidebarFooterSlot } from "@/components/sidebar-styles";
import { Dropdown, DROPDOWN_PICKER } from "@/components/ui";
import { useRoutineUnread } from "@/features/attention/summary";
import { usePreferences } from "@/features/preferences/preferences";
import { useIsAdmin } from "@/features/updates/updates-api";
import { useTranslation } from "@/i18n";
import { native, nativeKind } from "@/lib/native";

/** Routine runs not opened yet: quiet, a result to read and not a request. */
function RoutinesCount() {
  const { t } = useTranslation(["shell"]);
  const count = useRoutineUnread();
  if (!count) return null;
  return (
    <Tag theme="muted" size="tiny" className="ml-auto tabular-nums">
      <span className="sr-only">{t("launcher.unread", { count })}</span>
      <span aria-hidden="true">{count > 99 ? "99+" : count}</span>
    </Tag>
  );
}

function PageLink({ link, onOpen }: { link: AppLink; onOpen: () => void }) {
  const { t } = useTranslation(["shell"]);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const active = isActive(link, pathname);
  const params = "params" in link ? link.params : undefined;
  const Icon = link.icon;
  return (
    <li>
      <Link
        to={link.to as string}
        params={params as never}
        aria-current={active ? "page" : undefined}
        onClick={onOpen}
        className={cn(
          "flex h-8 items-center gap-2 rounded-md px-2 text-sm font-medium whitespace-nowrap hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
          active && railRowActive,
        )}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        {t(link.labelKey)}
        {link.id === "routines" && <RoutinesCount />}
      </Link>
    </li>
  );
}

function PageSection({ group, onOpen }: { group: PageGroup; onOpen: () => void }) {
  const { t } = useTranslation(["shell"]);
  const headId = useId();
  return (
    <div>
      <h3 id={headId} className="label-mono pt-2 pb-1 pl-2">
        {t(group.labelKey)}
      </h3>
      <ul aria-labelledby={headId} className="grid grid-cols-2 gap-px">
        {group.links.map((link) => (
          <PageLink key={link.id} link={link} onOpen={onOpen} />
        ))}
      </ul>
    </div>
  );
}

/** What only the phone app has. */
const PHONE_ROW =
  "flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";

/** "All pages": every destination that is not a bot or a room, in one panel. `collapsed` is the icon of the rail. */
export function SidebarLauncher({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation(["shell"]);
  const allPages = t("launcher.allPages");
  const [open, setOpen] = useState(false);
  const { preferences } = usePreferences();
  const admin = useIsAdmin();
  const close = () => setOpen(false);
  const trigger = (
    // No hint: expanded, the button shows its name; collapsed, the ActionHint around the Dropdown's child names it.
    <button
      type="button"
      aria-label={collapsed ? allPages : undefined}
      className={collapsed ? railRow : sidebarFooterRow}
    >
      <span className={collapsed ? "contents" : sidebarFooterSlot}>
        <SquaresFourIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </span>
      {!collapsed && allPages}
    </button>
  );
  return (
    <Dropdown
      asChild
      hover={false}
      open={open}
      onChange={setOpen}
      side={collapsed ? "right" : "top"}
      align="start"
      aria-label={allPages}
      className={cn(DROPDOWN_PICKER, "w-72 max-w-[calc(100vw-1rem)]")}
      trigger={collapsed ? <ActionHint label={allPages}>{trigger}</ActionHint> : trigger}
    >
      <nav aria-label={allPages} className="max-h-[70dvh] overflow-y-auto text-foreground">
        {nativeKind() === "mobile" && (
          <Link to="/scan" onClick={close} className={PHONE_ROW}>
            <ScanIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            {t("launcher.scan")}
          </Link>
        )}
        {pageGroups(preferences.navMode, admin).map((group) => (
          <PageSection key={group.id} group={group} onOpen={close} />
        ))}
        {nativeKind() === "mobile" && (
          // The phone app keeps several servers: this goes back to its list.
          <button
            type="button"
            className={cn(PHONE_ROW, "mt-2 border-t border-border")}
            onClick={() => {
              close();
              native.showServers();
            }}
          >
            <HardDrivesIcon
              className="size-4.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            {t("launcher.servers")}
          </button>
        )}
      </nav>
    </Dropdown>
  );
}
