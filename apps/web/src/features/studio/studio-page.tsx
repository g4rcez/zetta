import {
  PulseIcon as ActivityIcon,
  ChatTeardropTextIcon,
  GearSixIcon,
  GitBranchIcon,
  KeyIcon,
  DevicesIcon,
  MicrophoneIcon,
  PhoneIcon,
  PlugIcon,
  SealCheckIcon,
  SignpostIcon,
  ShieldCheckIcon,
  UsersIcon,
  UserPlusIcon,
  SquaresFourIcon,
  type Icon,
} from "@phosphor-icons/react";
import { Link, useNavigate, useParams, useRouteContext, useSearch } from "@tanstack/react-router";
import { Suspense, lazy, useState } from "react";

import { useTranslation } from "@/i18n";

import { useBots } from "../chat/use-bots";
import { Loading } from "../shared/ui";
import { isRailTab, studioTabs, type StudioTab } from "./studio-tabs";
import { useLoadError } from "./studio-queries";
import { Alert } from "@g4rcez/components/alert";

// Each tab is its own chunk: opening Studio no longer downloads every tab (the workflow canvas alone pulls in @xyflow/react).
const Accounts = lazy(() => import("./accounts").then((m) => ({ default: m.Accounts })));
import { parseActivityOutcome, parseActivityView } from "./activity-view";
import { parseGovernanceSearch, type GovernanceSearch } from "./governance-search";
import { parsePhoneSearch, type PhoneSearch } from "../phone/phone-filters";
import { parsePluginsSearch, type PluginsSearch } from "./plugins-filters";
import { parseSettingsSearch, type SettingsSearch } from "./settings-filters";
import { isRootIdentity } from "@/lib/identity-client";
const Activity = lazy(() => import("./activity").then((m) => ({ default: m.Activity })));
const Governance = lazy(() => import("./governance").then((m) => ({ default: m.Governance })));
const Computer = lazy(() => import("./computer").then((m) => ({ default: m.Computer })));
const Invites = lazy(() => import("./invites").then((m) => ({ default: m.Invites })));
const Voice = lazy(() => import("./voice").then((m) => ({ default: m.Voice })));
const Decisions = lazy(() => import("./decisions").then((m) => ({ default: m.Decisions })));
const Overview = lazy(() => import("./overview").then((m) => ({ default: m.Overview })));
const Plugins = lazy(() => import("./plugins").then((m) => ({ default: m.Plugins })));
const Snapshots = lazy(() => import("./snapshots").then((m) => ({ default: m.Snapshots })));
const Workflows = lazy(() => import("./workflows").then((m) => ({ default: m.Workflows })));
const PhoneNumbersPage = lazy(() =>
  import("../phone/phone-admin").then((m) => ({ default: m.PhoneNumbersPage })),
);
const ServerSettingsPage = lazy(() =>
  import("./server-settings").then((m) => ({ default: m.ServerSettingsPage })),
);
const WorkspaceRulesPage = lazy(() =>
  import("../workspace-rules/rules-page").then((m) => ({ default: m.WorkspaceRulesPage })),
);
const OutputStyles = lazy(() =>
  import("./output-styles").then((m) => ({ default: m.OutputStyles })),
);

const allTabs = studioTabs.filter((t) => !isRailTab(t.slug));
/** The sections an administrator alone sees in the side nav. */
const ADMIN_TABS: readonly string[] = ["phone", "rules", "governance", "settings"];
const ICON: Record<StudioTab, Icon> = {
  overview: SquaresFourIcon,
  "output-styles": ChatTeardropTextIcon,
  workflows: GitBranchIcon,
  decisions: SignpostIcon,
  accounts: KeyIcon,
  computer: DevicesIcon,
  plugins: PlugIcon,
  snapshots: UsersIcon,
  invites: UserPlusIcon,
  phone: PhoneIcon,
  voice: MicrophoneIcon,
  rules: ShieldCheckIcon,
  governance: SealCheckIcon,
  settings: GearSixIcon,
  activity: ActivityIcon,
};
export function StudioPage() {
  const { t } = useTranslation(["studio"]);
  const { tab: slug } = useParams({ from: "/_auth/studio/$tab" });
  const { identity } = useRouteContext({ from: "/_auth/studio/$tab" });
  const search = useSearch({ from: "/_auth/studio/$tab" });
  const navigate = useNavigate();
  const current = studioTabs.find((x) => x.slug === slug) ?? studioTabs[0];
  const tab: StudioTab = current.slug;
  const tabs = allTabs.filter((x) => identity.isAdmin || !ADMIN_TABS.includes(x.slug));
  // The workflows editor starts a step on the first bot; its pickers search the server.
  const { bots, error: botsError } = useBots();
  const [error, setError] = useState<string>();
  useLoadError(botsError, setError);
  const phoneSearch = parsePhoneSearch(search);
  const setPhoneSearch = (next: PhoneSearch, how: "push" | "replace") =>
    void navigate({
      to: "/studio/$tab",
      params: { tab: "phone" },
      search: next,
      replace: how === "replace",
    });
  const settingsSearch = parseSettingsSearch(search);
  const setSettingsSearch = (next: SettingsSearch, how: "push" | "replace") =>
    void navigate({
      to: "/studio/$tab",
      params: { tab: "settings" },
      search: next,
      replace: how === "replace",
    });
  const pluginsSearch = parsePluginsSearch(search);
  const setPluginsSearch = (next: PluginsSearch, how: "push" | "replace") =>
    void navigate({
      to: "/studio/$tab",
      params: { tab: "plugins" },
      search: next,
      replace: how === "replace",
    });
  const governanceSearch = parseGovernanceSearch(search);
  const setGovernanceSearch = (next: GovernanceSearch, how: "push" | "replace") =>
    void navigate({
      to: "/studio/$tab",
      params: { tab: "governance" },
      search: next,
      replace: how === "replace",
    });
  // The plugin catalog is a full-width page: no section nav, no width cap.
  const full = tab === "plugins";
  return (
    <div className="h-full overflow-y-auto">
      <div
        className={`mx-auto grid w-full grid-cols-[minmax(0,1fr)] gap-5 p-4 md:p-8 ${full ? "" : "max-w-6xl lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-10"}`}
      >
        <nav
          aria-label={t("page.sections")}
          hidden={full}
          className="lg:sticky lg:top-8 lg:self-start"
        >
          <h1 className="label-mono mb-3 hidden px-3 lg:block">{t("page.title")}</h1>
          <h1 className="sr-only lg:hidden">{t("page.title")}</h1>
          <div className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 [scrollbar-width:none] lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0 lg:pb-0">
            {tabs.map(({ slug: to, label }) => {
              const Icon = ICON[to];
              const active = to === tab;
              return (
                <Link
                  key={to}
                  to="/studio/$tab"
                  params={{ tab: to }}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setError(undefined)}
                  className={`relative flex shrink-0 touch-manipulation items-center gap-2.5 whitespace-nowrap rounded-md lg:whitespace-normal px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-ring ${active ? "bg-accent font-medium text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}
                >
                  <Icon aria-hidden="true" className="size-4 shrink-0" />
                  {label}
                </Link>
              );
            })}
          </div>
        </nav>
        <div className="min-w-0 space-y-6">
          <header>
            <h2 className="text-2xl text-balance">{current.label}</h2>
            <p className="text-sm text-pretty text-muted-foreground">{current.blurb}</p>
          </header>
          {error && <Alert theme="danger">{error}</Alert>}
          <div id="studio-panel" className="min-w-0">
            <Suspense fallback={<Loading />}>
              {tab === "overview" && <Overview onError={setError} />}
              {tab === "output-styles" && <OutputStyles onError={setError} />}
              {tab === "workflows" && <Workflows bots={bots} onError={setError} />}
              {tab === "decisions" && <Decisions onError={setError} />}
              {tab === "accounts" && (
                <Accounts
                  onError={setError}
                  engine={typeof search.engine === "string" ? search.engine : undefined}
                />
              )}
              {tab === "computer" && <Computer onError={setError} />}
              {tab === "plugins" && (
                <Plugins onError={setError} search={pluginsSearch} setSearch={setPluginsSearch} />
              )}
              {tab === "snapshots" && <Snapshots onError={setError} />}
              {tab === "invites" && <Invites isAdmin={identity.isAdmin} />}
              {tab === "phone" && (
                <PhoneNumbersPage
                  admin={identity.isAdmin}
                  root={isRootIdentity(identity)}
                  search={phoneSearch}
                  setSearch={setPhoneSearch}
                />
              )}
              {tab === "voice" && <Voice />}
              {tab === "rules" && <WorkspaceRulesPage admin={identity.isAdmin} />}
              {tab === "settings" && (
                <ServerSettingsPage
                  admin={identity.isAdmin}
                  root={isRootIdentity(identity)}
                  search={settingsSearch}
                  setSearch={setSettingsSearch}
                />
              )}
              {tab === "governance" &&
                (identity.isAdmin ? (
                  <Governance
                    onError={setError}
                    search={governanceSearch}
                    setSearch={setGovernanceSearch}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">{t("governance.adminOnly")}</p>
                ))}
              {tab === "activity" && (
                <Activity
                  onError={setError}
                  view={parseActivityView(search.view)}
                  onView={(view) =>
                    void navigate({
                      to: "/studio/$tab",
                      params: { tab: "activity" },
                      search: view === "trail" ? {} : { view },
                      replace: true,
                    })
                  }
                  outcome={parseActivityOutcome(search.outcome)}
                  onOutcome={(outcome) =>
                    void navigate({
                      to: "/studio/$tab",
                      params: { tab: "activity" },
                      search: outcome === "all" ? {} : { outcome },
                      replace: true,
                    })
                  }
                />
              )}
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  );
}
