import { ActionHint } from "@/components/action-hint";
import { Link, useRouterState } from "@tanstack/react-router";
import { ListIcon } from "@phosphor-icons/react";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Modal } from "@g4rcez/components/modal";

import { useBackgroundNotifications } from "@/features/attention/background-notifications";
import { PausedBanner } from "@/features/agents/pause-agents";
import { useSidebarSide } from "@/features/preferences/preferences";
import { NewVersionNotice } from "@/features/updates/new-version-notice";
import { useDeviceWakeLock } from "@/lib/keep-awake";
import { useTranslation } from "@/i18n";
import { AppCommandPalette } from "@/features/command-palette/app-command-palette";

import { AppSidebar } from "./app-sidebar";
import { cn } from "@zetta/ui/lib/utils";
import { DRAWER_FLUSH } from "./ui";
import { Logo } from "./logo";
import { railRow } from "./rail-row";

const DESKTOP = "(min-width: 768px)";
const subscribe = (notify: () => void) => {
  const query = window.matchMedia(DESKTOP);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
};
const isDesktop = () => window.matchMedia(DESKTOP).matches;

/**
 * The signed-in app frame (DESIGN.md "Shell"): one sidebar on the `--sidebar` ground and the page in one inset panel. Below
 * 768px the panel fills the screen and the sidebar opens as a sheet from a 48px top bar.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation(["shell"]);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const side = useSidebarSide();
  const desktop = useSyncExternalStore(subscribe, isDesktop, () => true);
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  useBackgroundNotifications();
  useDeviceWakeLock();
  // A route change closes the phone sheet, so a tap on a row lands on its page.
  useEffect(() => setNavOpen(false), [pathname]);
  const search = useCallback(() => {
    setNavOpen(false);
    setPaletteOpen(true);
  }, []);
  return (
    // The sidebar stays first in the DOM (tab order, screen readers); on the right it is only laid out last.
    <div
      className={`flex h-svh flex-col overflow-clip bg-sidebar text-sidebar-foreground ${side === "right" ? "md:flex-row-reverse" : "md:flex-row"}`}
    >
      {desktop ? (
        <AppSidebar onSearch={search} />
      ) : (
        <>
          <header className="flex h-12 shrink-0 items-center gap-1 border-b border-sidebar-border px-1">
            <ActionHint label={t("nav.open")}>
              <button
                type="button"
                aria-label={t("nav.open")}
                aria-expanded={navOpen}
                onClick={() => setNavOpen(true)}
                // A thumb's target (44px), not the 32px of a pointer's rail row.
                className={cn(railRow, "size-11")}
              >
                <ListIcon className="size-6" aria-hidden="true" />
              </button>
            </ActionHint>
            {/* No hint: it shows the Zetta wordmark. */}
            <Link
              to="/"
              aria-label={t("nav.home")}
              className="flex items-center gap-2 rounded-md px-1 py-1 focus-visible:outline-2 focus-visible:outline-ring"
            >
              <Logo size={20} tile />
              <span className="text-sm font-semibold">Zetta</span>
            </Link>
          </header>
          <Modal
            type="drawer"
            forceType
            open={navOpen}
            onChange={setNavOpen}
            position={side}
            ariaTitle={t("nav.title")}
            closable={false}
            resizer={false}
            overlayClickClose
            className={`${DRAWER_FLUSH} [--var-modal-drawer-max-inline-size:85vw] bg-sidebar text-sm text-sidebar-foreground`}
            bodyClassName="w-[75vw] sm:w-sm"
          >
            <AppSidebar mobile onSearch={search} />
          </Modal>
        </>
      )}
      <main
        className={`min-h-0 min-w-0 flex-1 overflow-y-auto bg-background text-foreground md:my-2 ${side === "right" ? "md:ml-2" : "md:mr-2"} md:rounded-xl md:border md:border-border`}
      >
        <PausedBanner />
        <NewVersionNotice />
        {children}
      </main>
      <AppCommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
    </div>
  );
}
