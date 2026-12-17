import { ArrowDownIcon, ArrowUpIcon, XIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { ActionHint } from "@/components/action-hint";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge } from "../shared/ui";
import {
  engineAccountsApi,
  engineAccountsQueries,
  type BotFallbacks,
  type EngineAccount,
} from "./engine-accounts-api";

/** The list with one account moved a place up or down. A move past either end leaves it as it is. */
export function moved<T>(list: readonly T[], at: number, by: -1 | 1): T[] {
  const to = at + by;
  if (at < 0 || at >= list.length || to < 0 || to >= list.length) return [...list];
  const next = [...list];
  next[at] = list[to]!;
  next[to] = list[at]!;
  return next;
}

type RowProps = {
  account: BotFallbacks["accounts"][number] | EngineAccount;
  number: number;
  last: boolean;
  restingUntil: string | null;
  now: number;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
};
function FallbackRow({ account, number, last, restingUntil, now, onMove, onRemove }: RowProps) {
  const { t } = useTranslation(["engineAccounts"]);
  const resting = restingUntil && Date.parse(restingUntil) > now;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          <span className="sr-only">{t("fallbacks.position", { number })}</span>
          <span aria-hidden="true">{number}.</span>
        </span>
        <span className="truncate text-sm">{account.label}</span>
        {resting && (
          <Badge tone="warning">
            {t("fallbacks.resting", { when: relativeTime(restingUntil, now) })}
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-1">
        <ActionHint label={t("fallbacks.up")}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("fallbacks.up")}
            disabled={number === 1}
            onClick={() => onMove(-1)}
          >
            <ArrowUpIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("fallbacks.down")}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("fallbacks.down")}
            disabled={last}
            onClick={() => onMove(1)}
          >
            <ArrowDownIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
        <ActionHint label={t("fallbacks.remove")}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-label={t("fallbacks.remove")}
            onClick={onRemove}
          >
            <XIcon aria-hidden="true" className="size-4" />
          </Button>
        </ActionHint>
      </div>
    </li>
  );
}

type Props = {
  botId: string;
  /** The accounts this person may list: their own of the bot's engine, and the workspace's when they own the bot. */
  candidates: EngineAccount[];
};
/**
 * The accounts a bot falls back on when its own reaches a limit, in the order they are tried. Each shows when it is back if it is
 * resting now. The order is changed with the move buttons, never by dragging, so a keyboard does it too.
 */
export function BotFallbackAccounts({ botId, candidates }: Props) {
  const { t } = useTranslation(["engineAccounts", "common"]);
  const saved = useQuery(engineAccountsQueries.fallbacks(botId));
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (saved.data) setIds(saved.data.accounts.map((a) => a.id));
  }, [saved.data]);
  if (!saved.data) return null;

  const known = new Map<string, BotFallbacks["accounts"][number] | EngineAccount>([
    ...candidates.map((a) => [a.id, a] as const),
    ...saved.data.accounts.map((a) => [a.id, a] as const),
  ]);
  const resting = new Map(saved.data.accounts.map((a) => [a.id, a.restingUntil]));
  const max = saved.data.max;
  const open = candidates.filter((a) => !ids.includes(a.id));
  const dirty = ids.join() !== saved.data.accounts.map((a) => a.id).join();
  const now = Date.now();

  async function save() {
    setBusy(true);
    try {
      await engineAccountsApi.saveFallbacks(botId, ids);
      await saved.refetch();
      toast.success(t("fallbacks.saved"));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label={t("fallbacks.title")} className="space-y-2">
      <header>
        <h4 className="text-sm font-medium">{t("fallbacks.title")}</h4>
        <p className="text-xs text-pretty text-muted-foreground">{t("fallbacks.hint")}</p>
      </header>
      {ids.length === 0 ? (
        <p className="text-xs text-pretty text-muted-foreground">{t("fallbacks.none")}</p>
      ) : (
        <ol aria-label={t("fallbacks.list")} className="space-y-1.5">
          {ids.map((id, i) => {
            const account = known.get(id);
            return account ? (
              <FallbackRow
                key={id}
                account={account}
                number={i + 1}
                last={i === ids.length - 1}
                restingUntil={resting.get(id) ?? null}
                now={now}
                onMove={(by) => setIds(moved(ids, i, by))}
                onRemove={() => setIds(ids.filter((x) => x !== id))}
              />
            ) : null;
          })}
        </ol>
      )}
      {ids.length < max ? (
        <Select
          title={t("fallbacks.add")}
          required={false}
          value=""
          placeholder={open.length ? t("fallbacks.choose") : t("fallbacks.noneToAdd")}
          disabled={open.length === 0}
          onChange={(e) => e.target.value && setIds([...ids, e.target.value])}
          options={open.map((a) => ({
            value: a.id,
            label:
              a.use === "workspace" || a.use === "workspace_extra"
                ? t("fallbacks.ofWorkspace", { name: a.label })
                : a.label,
          }))}
        />
      ) : (
        <p className="text-xs text-muted-foreground">{t("fallbacks.full", { max })}</p>
      )}
      {ids.length > 0 && (
        <p className="text-xs text-pretty text-muted-foreground">{t("fallbacks.session")}</p>
      )}
      <Button type="button" size="sm" disabled={busy || !dirty} onClick={() => void save()}>
        {t("fallbacks.save")}
      </Button>
    </section>
  );
}
