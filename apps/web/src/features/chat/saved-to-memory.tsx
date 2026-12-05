import { Link } from "@tanstack/react-router";

import { Trans, useTranslation } from "@/i18n";

/** The notice after a reply was saved to memory, with the way there. */
export function SavedToMemory({ slug }: { slug: string }) {
  const { t } = useTranslation(["chat"]);
  return (
    <Trans
      t={t}
      i18nKey="memoryNote.saved"
      components={{
        memory: <Link to="/memory/$slug" params={{ slug }} className="underline" />,
      }}
    />
  );
}
