import { CheckIcon, CopyIcon } from "@phosphor-icons/react";

import { ActionHint } from "@/components/action-hint";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { useCopy } from "../shared/use-copy";

const ignoreCopyFailure = () => {};

/** Copies `text` to the clipboard; reports success for a moment. Never throws when the clipboard is unavailable. */
export function CopyButton({
  text,
  label,
  className = "",
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const { copied: done, copy } = useCopy(ignoreCopyFailure);
  const name = label ?? t("common:copy");
  return (
    <ActionHint label={done ? t("copy.done") : name} closeOnClick={false}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className={className}
        aria-label={done ? t("copy.doneLabel") : name}
        onClick={() => void copy(text)}
      >
        {/* Only the check animates in: a class on both would fade every copy icon in on page load. */}
        {done ? <CheckIcon key="done" className="enter-swap" /> : <CopyIcon key="copy" />}
      </Button>
    </ActionHint>
  );
}

export function CodeBlock({ text }: { text: string }) {
  const { t } = useTranslation(["chat"]);
  return (
    <div className="chat-code">
      <CopyButton text={text} label={t("copy.code")} className="chat-code-copy" />
      <pre tabIndex={0} aria-label={t("copy.codeLabel")}>
        <code>{text}</code>
      </pre>
    </div>
  );
}
