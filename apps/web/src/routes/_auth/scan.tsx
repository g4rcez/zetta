import { createFileRoute } from "@tanstack/react-router";

import { ScanPage } from "@/features/scan/scan-page";
import { t } from "@/i18n";

type ScanSearch = { code?: string };

/** The phone app's code reader. The number of the product on screen lives in the address; what a QR code said does not. */
export const Route = createFileRoute("/_auth/scan")({
  head: () => ({ meta: [{ title: `${t("shell:titles.scan")} · zetta` }] }),
  // The address turns a number typed in it into a number: keep the digits either way.
  validateSearch: (search: Record<string, unknown>): ScanSearch => {
    const code = typeof search.code === "number" ? String(search.code) : search.code;
    return typeof code === "string" && /^\d{1,20}$/.test(code) ? { code } : {};
  },
  component: RouteComponent,
});

function RouteComponent() {
  const { code } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <ScanPage
      code={code}
      onCode={(next) => {
        if (next !== code) void navigate({ search: next ? { code: next } : {} });
      }}
    />
  );
}
