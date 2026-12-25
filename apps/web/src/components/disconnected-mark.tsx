import { PlugsIcon } from "@phosphor-icons/react";

import { useTranslation } from "@/i18n";

/** The red mark of a disconnected bot, for the corner of its picture. Red with a pulled plug, so color never says it alone. */
export function DisconnectedMark() {
  const { t } = useTranslation(["shell"]);
  return (
    <span
      role="img"
      aria-label={t("botStatus.disconnected")}
      className="flex size-4 items-center justify-center rounded-full bg-red-600 text-white"
    >
      <PlugsIcon aria-hidden="true" weight="bold" className="size-2.5" />
    </span>
  );
}
