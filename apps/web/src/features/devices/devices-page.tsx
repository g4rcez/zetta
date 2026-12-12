import { Alert } from "@g4rcez/components/alert";
import {
  DeviceMobileIcon,
  DeviceTabletIcon,
  DevicesIcon,
  LaptopIcon,
  QuestionIcon,
  TerminalWindowIcon,
  type Icon,
} from "@phosphor-icons/react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { DeviceForm } from "@zetta/core/user-agent";

import { LoadMore } from "@/components/load-more";
import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { toast } from "@/lib/notify";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { labelDevice } from "../preferences/device";
import { PairPhoneCard } from "../preferences/pair-phone-card";
import { profileApi, profileQueries, type ProfileSession } from "../preferences/profile-api";
import { Section } from "../preferences/section";
import { relativeTime } from "../shared/relative-time";
import { Badge, ConfirmButton } from "../shared/ui";
import { DevicesPanel } from "../studio/devices";
import { computerQueries } from "../studio/studio-queries";

/** The list refetches on its own this often, so "online" and "last active 3m ago" stay true while the page stays open. */
const REFRESH_MS = 30_000;

const FORM_ICON: Record<DeviceForm, Icon> = {
  phone: DeviceMobileIcon,
  tablet: DeviceTabletIcon,
  computer: LaptopIcon,
  unknown: QuestionIcon,
};

function Presence({ session }: { session: ProfileSession }) {
  const { t } = useTranslation(["devices"]);
  if (session.online) return <Badge tone="success">{t("signedIn.online")}</Badge>;
  return (
    <span className="text-xs text-muted-foreground">
      {session.lastActiveAt
        ? t("signedIn.lastActive", { when: relativeTime(session.lastActiveAt) })
        : t("signedIn.offline")}
    </span>
  );
}

function SessionItem({
  session,
  onSignOut,
}: {
  session: ProfileSession;
  onSignOut: (id: string) => Promise<void>;
}) {
  const { t } = useTranslation(["devices"]);
  const FormIcon = FORM_ICON[session.form];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
      <FormIcon size={20} aria-hidden className="shrink-0 text-muted-foreground" />
      <strong className="font-medium">{labelDevice(session)}</strong>
      {session.device === "this" && (
        <span className="rounded-sm bg-primary/10 px-2 text-xs font-medium text-primary">
          {t("signedIn.thisDevice")}
        </span>
      )}
      <Presence session={session} />
      <span className="text-xs text-muted-foreground">
        {t(`form.${session.form}`)} · {t(`client.${session.client}`)} ·{" "}
        {session.ipAddress ?? t("signedIn.unknownAddress")} ·{" "}
        {t("signedIn.signedIn", { when: relativeTime(session.createdAt) })}
      </span>
      {session.device === "other" && (
        <span className="ml-auto">
          <ConfirmButton
            label={t("signedIn.signOut")}
            question={t("signedIn.signOutQuestion")}
            confirmLabel={t("signedIn.signOut")}
            onConfirm={() => onSignOut(session.id)}
          />
        </span>
      )}
    </li>
  );
}

/** Every browser, phone and app signed in to the account, which of them are online now, and a way to sign one (or all the others) out. */
function SignedInSection() {
  const { t } = useTranslation(["devices", "common"]);
  const qc = useQueryClient();
  const sessions = useInfiniteQuery({ ...profileQueries.sessions(), refetchInterval: REFRESH_MS });
  const rows = sessions.data && flatItems(sessions.data);
  const others = rows?.filter((s) => s.device === "other").length ?? 0;
  const reload = () => qc.invalidateQueries({ queryKey: ["profile", "sessions"] });

  async function signOut(id: string) {
    try {
      await profileApi.revokeSession(id);
      toast.success(t("signedIn.signedOut"));
    } catch (e) {
      toast.error(errorMessage(e, t("signedIn.signOutError")));
    }
    // Also after a failure: the session may already be gone, and the list should say so.
    await reload();
  }
  async function signOutOthers() {
    const { error } = await authClient.revokeOtherSessions();
    if (error) toast.error(t("signedIn.othersError"));
    else toast.success(t("signedIn.othersSignedOut"));
    await reload();
  }

  return (
    <Section id="signed-in" title={t("signedIn.title")} description={t("signedIn.description")}>
      {sessions.isError ? (
        <Alert theme="danger">{errorMessage(sessions.error, t("signedIn.loadError"))}</Alert>
      ) : !rows ? (
        <p className="text-sm text-muted-foreground">{t("common:loading")}</p>
      ) : (
        <ul aria-label={t("signedIn.list")} className="divide-y border-y">
          {rows.map((s) => (
            <SessionItem key={s.id} session={s} onSignOut={signOut} />
          ))}
          {sessions.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={sessions.isFetchingNextPage}
              onMore={() => void sessions.fetchNextPage()}
            />
          )}
        </ul>
      )}
      {others > 0 && (
        <ConfirmButton
          label={t("signedIn.signOutOthers")}
          question={t("signedIn.signOutOthersQuestion")}
          confirmLabel={t("signedIn.signOut")}
          onConfirm={signOutOthers}
        />
      )}
    </Section>
  );
}

/** The computers that run the desktop app. Their list, sharing and removal are the Studio panel's; this page only says when there are none. */
function ComputersSection() {
  const { t } = useTranslation(["devices"]);
  const list = useInfiniteQuery(computerQueries.devices());
  const none = list.data !== undefined && flatItems(list.data).length === 0;
  if (!none) return <DevicesPanel onError={(m) => toast.error(m)} />;
  return (
    <Section id="computers" title={t("computers.title")} description={t("computers.description")}>
      <p className="text-sm text-muted-foreground">{t("computers.empty")}</p>
    </Section>
  );
}

/** Where the person is signed in and online, the computers their phone and bots can reach, and pairing a phone. */
export function DevicesPage() {
  const { t } = useTranslation(["devices"]);
  return (
    <PageFrame width="form">
      <PageHeader
        icon={DevicesIcon}
        title={t("page.title")}
        lede={t("page.intro")}
        actions={
          <Link
            to="/devices/run"
            className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <TerminalWindowIcon aria-hidden size={16} />
            {t("run.open")}
          </Link>
        }
      />
      <SignedInSection />
      <ComputersSection />
      <PairPhoneCard />
    </PageFrame>
  );
}
