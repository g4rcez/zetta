import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { refuseRoleChange, WORKSPACE_ROLES, type WorkspaceRole } from "@zetta/core/workspace";
import { ACCOUNT_ENGINE_LABELS, type AccountKind } from "@zetta/core/engine-accounts";
import { useState } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import type { BotFilters } from "../chat/use-bots";
import { LoadMore } from "@/components/load-more";
import { PersonIdentity } from "@/components/person-identity";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type PersonAccount,
} from "../engine-accounts/engine-accounts-api";
import { Badge, ConfirmButton, list, listItem, Loading, Panel } from "../shared/ui";
import { workspaceApi, workspaceQueries, type WorkspacePerson } from "./workspace-api";

const ROLE_KEY = {
  owner: "workspace:role.owner",
  admin: "workspace:role.admin",
  member: "workspace:role.member",
} as const satisfies Record<WorkspaceRole, string>;
const NOW_ROLE_KEY = {
  owner: "workspace:people.nowOwner",
  admin: "workspace:people.nowAdmin",
  member: "workspace:people.nowMember",
} as const satisfies Record<WorkspaceRole, string>;
const KIND_KEY = {
  login: "engineAccounts:account.kindLogin",
  token: "engineAccounts:account.kindToken",
  api_key: "engineAccounts:account.kindApiKey",
} as const satisfies Record<AccountKind, string>;

/** Only a bot of the person's own can be given to someone as their Chief. */
const MINE: BotFilters = { owner: "me" };

/** The roles the person looking may give this row, the current one included. Empty: they may not change it. */
export function rolesFor(
  me: WorkspaceRole,
  person: WorkspacePerson,
  owners: number,
): WorkspaceRole[] {
  const allowed = WORKSPACE_ROLES.filter(
    (to) =>
      to === person.role ||
      refuseRoleChange({
        actor: me,
        self: person.isYou,
        from: person.role,
        to,
        owners,
        targetIsRoot: person.isRoot,
      }) === null,
  );
  return allowed.length > 1 ? allowed : [];
}

type RowProps = {
  person: WorkspacePerson;
  roles: WorkspaceRole[];
  /** The person looking has a bot to give. */
  hasBots: boolean;
  busy: boolean;
  /** The agent accounts this person connected: the engine and the kind, never what it is called or what it holds. */
  accounts: readonly PersonAccount[];
  onDisconnect: (person: WorkspacePerson, account: PersonAccount) => Promise<void>;
  onRole: (person: WorkspacePerson, role: WorkspaceRole) => void;
  onShare: (person: WorkspacePerson, botId: string) => void;
  onUnshare: (person: WorkspacePerson) => Promise<void>;
};

function PersonRow({
  person,
  roles,
  hasBots,
  busy,
  accounts,
  onDisconnect,
  onRole,
  onShare,
  onUnshare,
}: RowProps) {
  const { t } = useTranslation(["workspace", "engineAccounts"]);
  // The bot picked for this person, until "Share" sends it.
  const [pick, setPick] = useState("");
  return (
    <li className={`${listItem} space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PersonIdentity
          card
          size={28}
          person={person}
          sub={person.title ? `${person.title} · ${person.email}` : person.email}
          trailing={
            person.isYou ? (
              <Badge>{t("people.you")}</Badge>
            ) : person.isRoot ? (
              <Badge tone="warning">{t("people.root")}</Badge>
            ) : undefined
          }
          className="max-w-full"
        />
        {roles.length > 0 ? (
          <div className="w-44">
            <Select
              title={t("people.roleOf", { name: person.name })}
              required={false}
              disabled={busy}
              value={person.role}
              options={roles.map((role) => ({ value: role, label: t(ROLE_KEY[role]) }))}
              onChange={(event) => onRole(person, event.target.value as WorkspaceRole)}
            />
          </div>
        ) : (
          <Badge>{t(ROLE_KEY[person.role])}</Badge>
        )}
      </div>
      {accounts.length > 0 && (
        <ul className="space-y-1 pl-9" aria-label={t("people.accountsOf", { name: person.name })}>
          {accounts.map((account) => (
            <li key={account.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                <span className="text-foreground">{ACCOUNT_ENGINE_LABELS[account.engine]}</span>
                {t(KIND_KEY[account.kind])}
                {account.state === "signed_out" && (
                  <Badge tone="warning">{t("people.signedOut")}</Badge>
                )}
              </span>
              {!person.isYou && (
                <ConfirmButton
                  label={t("people.disconnect")}
                  size="xs"
                  question={t("people.disconnectQuestion", {
                    engine: ACCOUNT_ENGINE_LABELS[account.engine],
                    name: person.name,
                  })}
                  confirmLabel={t("people.disconnect")}
                  onConfirm={() => onDisconnect(person, account)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {person.chief ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pl-9">
          <BotIdentity
            size={24}
            bot={{
              id: person.chief.botId,
              name: person.chief.name,
              avatar: person.chief.avatar,
              ...(person.chief.kind ? { kind: person.chief.kind } : {}),
            }}
            sub={t("people.sharedAsChief")}
          />
          <ConfirmButton
            label={t("people.takeAway")}
            question={t("people.takeAwayQuestion", { bot: person.chief.name, name: person.name })}
            confirmLabel={t("people.stopSharing")}
            onConfirm={() => onUnshare(person)}
          />
        </div>
      ) : (
        !person.isYou &&
        hasBots && (
          <div className="flex flex-wrap items-end gap-2 pl-9">
            <div className="min-w-56 max-w-xs flex-1">
              <SearchBotSelect
                label={t("people.chiefOf", { name: person.name })}
                placeholder={t("people.ownChief")}
                filters={MINE}
                disabled={busy}
                value={pick}
                onChange={setPick}
              />
            </div>
            {pick && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  onShare(person, pick);
                  setPick("");
                }}
              >
                {t("people.share")}
              </Button>
            )}
          </div>
        )
      )}
    </li>
  );
}

/**
 * The people of the workspace: who they are, their role, and the Chief someone shared with them. An owner sets any role, an
 * administrator moves people between member and administrator; the rule is the server's (`refuseRoleChange`), shown here so a choice
 * that would be refused is not offered.
 */
export function WorkspacePeoplePanel({ me, hasBots }: { me: WorkspaceRole; hasBots: boolean }) {
  const { t } = useTranslation(["workspace"]);
  const members = useInfiniteQuery(workspaceQueries.members());
  const people = members.data && flatItems(members.data);
  // The counts are the server's: one page does not say how many people or owners there are.
  const summary = useQuery(workspaceQueries.summary());
  const connected = useQuery(engineAccountsQueries.people());
  const [busy, setBusy] = useState(false);

  async function change(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try {
      await work();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const owners = summary.data?.owners ?? 0;
  const failed = members.error ?? summary.error;
  return (
    <Panel
      title={t("people.title")}
      count={summary.data?.total}
      description={t("people.description")}
    >
      {failed ? (
        <Alert theme="danger">{errorMessage(failed)}</Alert>
      ) : !people || !summary.data ? (
        <Loading />
      ) : (
        <ul className={list}>
          {people.map((person) => (
            <PersonRow
              key={person.userId}
              person={person}
              roles={rolesFor(me, person, owners)}
              hasBots={hasBots}
              busy={busy}
              accounts={(connected.data ?? []).filter((a) => a.userId === person.userId)}
              onDisconnect={(who, account) =>
                change(
                  () => engineAccountsApi.removeFor(who.userId, account.id),
                  t("people.disconnected", {
                    engine: ACCOUNT_ENGINE_LABELS[account.engine],
                    name: who.name,
                  }),
                )
              }
              onRole={(who, role) =>
                void change(
                  () => workspaceApi.setRole(who.userId, role),
                  t(NOW_ROLE_KEY[role], { name: who.name }),
                )
              }
              onShare={(who, botId) =>
                void change(
                  () => workspaceApi.shareChief(who.userId, botId),
                  t("people.chiefShared", { name: who.name }),
                )
              }
              onUnshare={(who) =>
                change(
                  () => workspaceApi.unshareChief(who.userId),
                  t("people.chiefUnshared", { name: who.name }),
                )
              }
            />
          ))}
          {members.hasNextPage && (
            <LoadMore
              as="li"
              hasMore
              loading={members.isFetchingNextPage}
              onMore={() => void members.fetchNextPage()}
            />
          )}
        </ul>
      )}
    </Panel>
  );
}
