import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { t } from "@/i18n";
import { ReviewPage } from "@/features/reviews/review-page";
import { parseReviewSearch, type ReviewSearch } from "@/features/reviews/review-search";
import { isUuid } from "@/features/shared/search-params";

export const Route = createFileRoute("/_auth/reviews_/$reviewId")({
  head: () => ({ meta: [{ title: `${t("shell:titles.review")} · zetta` }] }),
  validateSearch: (search: Record<string, unknown>): ReviewSearch => parseReviewSearch(search),
  component: RouteComponent,
});

function RouteComponent() {
  const { reviewId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  if (!isUuid(reviewId)) return null;
  return (
    <ReviewPage
      reviewId={reviewId}
      search={search}
      setSearch={(next, how) => void navigate({ search: next, replace: how === "replace" })}
    />
  );
}
