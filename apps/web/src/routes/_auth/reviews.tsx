import { Outlet, createFileRoute, useChildMatches, useNavigate } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ReviewsPage } from "@/features/reviews/reviews-page";
import { parseReviewsSearch, type ReviewsSearch } from "@/features/reviews/reviews-search";

export const Route = createFileRoute("/_auth/reviews")({
  head: () => ({ meta: [{ title: `${t("shell:titles.reviews")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): ReviewsSearch => parseReviewsSearch(search),
  component: RouteComponent,
});

/** The parent of /reviews/$reviewId: the list shows only when no review is open. */
function RouteComponent() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const child = useChildMatches();
  return child.length ? (
    <Outlet />
  ) : (
    <ReviewsPage
      search={search}
      setSearch={(next, how) => void navigate({ search: next, replace: how === "replace" })}
    />
  );
}
