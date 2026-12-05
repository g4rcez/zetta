import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { flatItems, removeItem, type Pages } from "@/lib/page";
import { useTranslation } from "@/i18n";
import { Empty, Loading } from "../shared/ui";
import { chatClient, errorMessage, type ApprovalRule, type Bot } from "./chat-client";
import { chatQueries } from "./chat-queries";

/** The changes this bot may make without a card, because the person chose "Always allow" on one. Each can be taken back. */
export function BotApprovalRules({ bot, notify }: { bot: Bot; notify: (m: string) => void }) {
  const { t } = useTranslation(["chat"]);
  const qc = useQueryClient();
  const options = chatQueries.approvalRules(bot.id);
  const list = useInfiniteQuery(options);
  const rules = list.data && flatItems<ApprovalRule>(list.data);
  const [revokeError, setRevokeError] = useState<string>();
  const error = revokeError ?? (list.error ? errorMessage(list.error) : undefined);
  async function revoke(rule: ApprovalRule) {
    try {
      await chatClient.revokeApprovalRule(rule.id);
      qc.setQueryData<Pages<ApprovalRule>>(options.queryKey, (d) =>
        removeItem(d, (r) => r.id === rule.id),
      );
      notify(t("approvalRules.asksAgain", { bot: bot.name, rule: rule.label }));
    } catch (e) {
      setRevokeError(errorMessage(e));
    }
  }
  if (error)
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  if (!rules) return <Loading />;
  if (!rules.length && !list.hasNextPage)
    return <Empty>{t("approvalRules.none", { bot: bot.name })}</Empty>;
  return (
    <ul className="divide-y divide-border rounded-md border border-border">
      {rules.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
          <span className="min-w-0 truncate">
            {r.label}
            {r.conversationId ? (
              <span className="text-muted-foreground">{t("approvalRules.oneChat")}</span>
            ) : null}
          </span>
          <Button size="xs" variant="ghost" onClick={() => void revoke(r)}>
            {t("approvalRules.askAgain")}
          </Button>
        </li>
      ))}
      {list.hasNextPage && (
        <LoadMore
          as="li"
          hasMore
          loading={list.isFetchingNextPage}
          onMore={() => void list.fetchNextPage()}
        />
      )}
    </ul>
  );
}
