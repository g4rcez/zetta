import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type InviteRole, type WorkspaceRole } from "@zetta/core/workspace";
import { useState } from "react";
import { t as translate, Trans, useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { BotIdentity } from "@/components/bot-identity";
import { LoadMore } from "@/components/load-more";
import { identityClient, getIdentityError } from "@/lib/identity-client";
import { flatItems } from "@/lib/page";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";

import { errorMessage } from "../chat/chat-client";
import { useBots, type BotFilters } from "../chat/use-bots";
import { InvitationManager } from "../identity/invitation-manager";
import { TeamPeoplePanel } from "../teams/team-people";
import { useTeamPages } from "../teams/use-teams";
import { Badge, ConfirmButton, Empty, list, listItem, Loading, Panel } from "../shared/ui";
import { WorkspacePeoplePanel } from "../workspace/people-panel";
import { DownloadWorkspace, OperatorPanel } from "../workspace/operator-panel";
import { StartWorkspace } from "../workspace/start-workspace";
import { workspaceQueries } from "../workspace/workspace-api";

const PENDING = workspaceQueries.invitations().queryKey;
const MINE: BotFilters = { owner: "me" };
const ROLE_KEY = {
  owner: "studio:invites.role.owner",
  admin: "studio:invites.role.admin",
  member: "studio:invites.role.member",
} as const satisfies Record<WorkspaceRole, string>;
/** An owner gives any role an invitation can carry; an administrator invites members. */
const OWNER_GRANTS: readonly InviteRole[] = ["member", "admin"];
const ADMIN_GRANTS: readonly InviteRole[] = ["member"];

/**
 * Studio > People: who is in this workspace and as what, who can still join it, and who is in each of your teams. Owners and
 * administrators invite people and set roles.
 */
export function Invites({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useTranslation(["studio"]);
  const tf = useTimeFormat();
  const qc = useQueryClient();
  const mine = useQuery({ ...workspaceQueries.mine(), enabled: isAdmin });
  const pending = useInfiniteQuery({ ...workspaceQueries.invitations(), enabled: isAdmin });
  const waiting = pending.data && flatItems(pending.data);
  // Whether there is a bot to give as someone's Chief: only one of the person's own can be.
  const hasBots = useBots([], MINE, { enabled: isAdmin }).bots.length > 0;
  const teams = useTeamPages();
  const [cancelledId, setCancelledId] = useState<string>();
  const reload = () => qc.invalidateQueries({ queryKey: PENDING });
  const cancel = useMutation({
    mutationFn: (invitationId: string) => identityClient.revoke(invitationId),
    onSuccess: (_, invitationId) => {
      setCancelledId(invitationId);
      toast.success(translate("studio:invites.revoked"));
    },
    onError: (e) => toast.error(getIdentityError(e)),
    onSettled: reload,
  });

  if (!isAdmin) return <Empty>{t("invites.notAllowed")}</Empty>;
  const role = mine.data?.role;
  return (
    <div className="space-y-6">
      {role && <WorkspacePeoplePanel me={role} hasBots={hasBots} />}
      <InvitationManager
        cancelledId={cancelledId}
        onChange={() => void reload()}
        roles={role === "owner" ? OWNER_GRANTS : ADMIN_GRANTS}
        offerChief={hasBots}
      />
      {mine.data?.isRoot && <StartWorkspace />}
      {mine.data?.isRoot && <OperatorPanel />}
      {!mine.data?.isRoot && role === "owner" && <DownloadWorkspace />}
      <Panel
        title={t("invites.title")}
        // A count only when it is every invitation.
        count={pending.hasNextPage ? undefined : waiting?.length}
        description={t("invites.description")}
      >
        {pending.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {errorMessage(pending.error)}
          </p>
        ) : !waiting ? (
          <Loading />
        ) : waiting.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("invites.empty")}</p>
        ) : (
          <ul className={list}>
            {waiting.map((i) => (
              <li
                key={i.invitationId}
                className={`${listItem} flex flex-wrap items-center justify-between gap-3`}
              >
                <span className="min-w-0 space-y-1">
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 truncate font-medium">{i.intendedEmail}</span>
                    {i.role !== "member" && <Badge>{t(ROLE_KEY[i.role])}</Badge>}
                  </span>
                  <span className="block text-muted-foreground">
                    <Trans
                      t={t}
                      i18nKey="invites.expires"
                      values={{ date: formatDateTime(i.expiresAt, tf) }}
                      components={{ time: <time dateTime={i.expiresAt} /> }}
                    />
                  </span>
                  {i.chief && (
                    <BotIdentity
                      size={20}
                      bot={{
                        id: i.chief.botId,
                        name: i.chief.name,
                        avatar: i.chief.avatar,
                        ...(i.chief.kind ? { kind: i.chief.kind } : {}),
                      }}
                      sub={t("invites.willBeChief")}
                    />
                  )}
                </span>
                <ConfirmButton
                  label={t("invites.revoke")}
                  question={t("invites.revokeQuestion", { email: i.intendedEmail })}
                  confirmLabel={t("invites.revokeConfirm")}
                  onConfirm={() =>
                    cancel.mutateAsync(i.invitationId).then(
                      () => undefined,
                      () => undefined,
                    )
                  }
                />
              </li>
            ))}
            {pending.hasNextPage && (
              <LoadMore
                as="li"
                hasMore
                loading={pending.isFetchingNextPage}
                onMore={() => void pending.fetchNextPage()}
              />
            )}
          </ul>
        )}
      </Panel>
      {teams.teams?.map((team) => (
        <TeamPeoplePanel key={team.id} teamId={team.id} title={team.name} />
      ))}
      {teams.hasMore && <LoadMore hasMore loading={teams.loadingMore} onMore={teams.more} />}
    </div>
  );
}
