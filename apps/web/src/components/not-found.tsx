import { Link } from "@tanstack/react-router";

import { Logo } from "@/components/logo";
import { useTranslation } from "@/i18n";

/** The page for an address nobody serves, drawn inside the app shell so the sidebar stays within reach. */
export function NotFound() {
  const { t } = useTranslation(["shell"]);
  return (
    <section className="mx-auto mt-16 flex w-full max-w-md flex-col items-center gap-6 p-4 text-center">
      <Logo size={72} />
      <div className="space-y-2">
        <h1 className="text-2xl text-balance">{t("notFound.title")}</h1>
        <p className="text-sm text-pretty text-muted-foreground">{t("notFound.body")}</p>
      </div>
      <div className="flex flex-wrap justify-center gap-4 text-sm">
        <Link
          to="/dashboard"
          className="underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t("notFound.home")}
        </Link>
        <Link
          to="/bots"
          className="text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          {t("notFound.bots")}
        </Link>
      </div>
    </section>
  );
}
