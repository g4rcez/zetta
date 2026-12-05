import { CheckIcon, CopyIcon, ArrowSquareOutIcon } from "@phosphor-icons/react";
import type { LinkSafetyModalProps } from "streamdown";
import { Button, Modal } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { useCopy } from "../shared/use-copy";

/** Asks before a link in a reply leaves the app. The dialog is the library `Modal`, so focus, Escape and the overlay behave like every other dialog. */
export function LinkSafetyModal({ isOpen, onClose, onConfirm, url }: LinkSafetyModalProps) {
  const { t } = useTranslation(["chat"]);
  const { copied, copy } = useCopy(() => toast.error(t("link.copyFailed")));
  return (
    <Modal
      open={isOpen}
      onChange={(open: boolean) => {
        if (!open) onClose();
      }}
      title={t("markdown.openExternalLink")}
      ariaDescription={t("markdown.externalLinkWarning")}
      overlayClickClose
    >
      <div className="flex flex-col gap-3 text-sm">
        <p className="text-muted-foreground">{t("markdown.externalLinkWarning")}</p>
        <p className="rounded-md bg-muted px-3 py-2 font-mono text-sm break-all">{url}</p>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" onClick={() => void copy(url)}>
            {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
            {copied ? t("markdown.copied") : t("markdown.copyLink")}
          </Button>
          <Button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            <ArrowSquareOutIcon aria-hidden="true" />
            {t("markdown.openLink")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
