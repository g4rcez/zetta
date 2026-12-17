import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "@/i18n";
import { PortalFetchError, fetchView } from "./public-api";
import { PublicReview } from "./public-review";

/**
 * What a client sees on opening a link: the items shared with them, no Zetta around them. The page asks for nothing but the link's own
 * data, and does nothing for a person who is signed in: it is the same page for everyone.
 */
export function PortalPublicPage({ token }: { token: string }) {
  const { t } = useTranslation(["portalPublic"]);
  const { data, error } = useQuery({
    queryKey: ["portal-public", token],
    queryFn: () => fetchView(token),
    retry: false,
    refetchOnWindowFocus: true,
  });
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl min-w-0 space-y-8 p-4 md:p-8">
        {error ? (
          <p role="alert" className="text-sm text-balance">
            {error instanceof PortalFetchError && error.kind === "not_found"
              ? t("notFound")
              : error instanceof PortalFetchError && error.kind === "too_many"
                ? t("tooMany")
                : t("loadError")}
          </p>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("loading")}
          </p>
        ) : (
          <>
            <header className="space-y-1 border-b pb-4">
              <h1 className="text-2xl text-balance">{data.portal.name}</h1>
              <p className="text-sm text-muted-foreground">
                {data.portal.role === "approver" ? t("canDecide") : t("readOnly")}
              </p>
            </header>
            {data.reviews.length === 0 && data.tasks.length === 0 && (
              <p className="text-sm text-muted-foreground">{t("empty")}</p>
            )}
            {data.reviews.map((review) => (
              <PublicReview
                key={review.id}
                token={token}
                review={review}
                canDecide={data.portal.role === "approver"}
              />
            ))}
            {data.tasks.length > 0 && (
              <section aria-label={t("tasks.title")} className="space-y-2">
                <h2 className="text-base font-medium">{t("tasks.title")}</h2>
                <ul className="divide-y overflow-hidden rounded-lg border bg-card">
                  {data.tasks.map((task) => (
                    <li key={task.id} className="px-3 py-2.5 text-sm">
                      {task.title}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
