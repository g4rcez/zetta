import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "@/lib/notify";

import { LoadMore } from "@/components/load-more";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { ConfirmButton } from "../shared/ui";
import { describeDevice } from "./device";
import { PairPhoneCard } from "./pair-phone-card";
import { profileQueries } from "./profile-api";
import { Section } from "./section";

/** Where the person is signed in, and a way to end every other session. */
export function SessionsSection() {
  const { t } = useTranslation(["preferences", "common"]);
  const qc = useQueryClient();
  const sessions = useInfiniteQuery(profileQueries.sessions());
  const rows = sessions.data && flatItems(sessions.data);
  const others = rows?.filter((s) => s.device === "other").length ?? 0;

  async function signOutOthers() {
    const { error } = await authClient.revokeOtherSessions();
    if (error) return void toast.error(t("sessions.signOutError"));
    toast.success(t("sessions.signedOut"));
    await qc.invalidateQueries({ queryKey: ["profile", "sessions"] });
  }

  return (
    <Section id="sessions" title={t("sessions.title")} description={t("sessions.description")}>
      {sessions.isError ? (
        <Alert theme="danger">{errorMessage(sessions.error, t("sessions.loadError"))}</Alert>
      ) : !rows ? (
        <p className="text-sm text-muted-foreground">{t("common:loading")}</p>
      ) : (
        <ul aria-label={t("sessions.list")} className="divide-y border-y">
          {rows.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
              <strong className="font-medium">{describeDevice(s.userAgent)}</strong>
              {s.device === "this" && (
                <span className="rounded-sm bg-primary/10 px-2 text-xs font-medium text-primary">
                  {t("sessions.thisDevice")}
                </span>
              )}
              <span className="text-xs text-muted-foreground">
                {s.ipAddress ?? t("sessions.unknownAddress")} ·{" "}
                {t("sessions.signedIn", { when: relativeTime(s.createdAt) })}
              </span>
            </li>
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
          label={t("sessions.signOutOthers")}
          question={t("sessions.signOutQuestion")}
          confirmLabel={t("sessions.signOut")}
          onConfirm={signOutOthers}
        />
      )}
      <PairPhoneCard />
    </Section>
  );
}
