import { isActionKind, type ActionKind } from "@zetta/core/action-kinds";

import { useTranslation } from "@/i18n";

/** What a card's kind of action means, in words (`@zetta/core/action-kinds`). */
const ACTION_KIND_KEY = {
  delete: "proposal.actionKind.delete",
  send: "proposal.actionKind.send",
  share: "proposal.actionKind.share",
  post: "proposal.actionKind.post",
  pay: "proposal.actionKind.pay",
  credentials: "proposal.actionKind.credentials",
} as const satisfies Record<ActionKind, string>;

type Props = {
  /** The kinds the server found on the card. A kind this version does not know is left out. */
  kinds: readonly string[] | undefined;
  /** The kinds the workspace asks about every time: with one, the card says why it offers no way to remember the answer. */
  askEveryTime?: readonly string[] | undefined;
};

/** One line per kind of action of an approval card ("This deletes something"), then why the answer is for this time only. */
export function ActionKindLines({ kinds, askEveryTime }: Props) {
  const { t } = useTranslation(["chat"]);
  const known = (kinds ?? []).filter(isActionKind);
  if (!known.length) return null;
  return (
    <>
      {known.map((k) => (
        <p key={k} data-action-kind={k} className="text-xs font-medium text-foreground">
          {t(ACTION_KIND_KEY[k])}
        </p>
      ))}
      {!!askEveryTime?.length && (
        <p className="text-xs text-pretty text-muted-foreground">{t("proposal.asksEveryTime")}</p>
      )}
    </>
  );
}
