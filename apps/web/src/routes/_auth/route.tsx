import { Link, Outlet, createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { WarningIcon } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";

import { AppShell } from "@/components/app-shell";
import { useRouteChrome } from "@/components/shell-routes";
import { Logo } from "@/components/logo";
import { authClient } from "@/lib/auth-client";
import { cachedAuthGuard } from "@/lib/auth-guard";
import { useLiveEvents } from "@/lib/live-events";
import { queryClient } from "@/lib/query-client";
import { identityQueries } from "@/features/identity/identity-queries";
import { SidebarDataProvider } from "@/features/chat/sidebar-data";
import { HarnessSignInDialog } from "@/features/engine-accounts/harness-sign-in-dialog";
import { call } from "@/features/chat/chat-client";
import { useTranslation } from "@/i18n";
import {
  IdentityRequestError,
  getIdentityError,
  identityClient,
  isRootIdentity,
} from "@/lib/identity-client";

function CheckingMembership() {
  const { t } = useTranslation(["shell"]);
  return (
    <p className="p-6" role="status">
      {t("access.membership")}
    </p>
  );
}

export const Route = createFileRoute("/_auth")({
  component: AuthLayout,
  pendingComponent: CheckingMembership,
  errorComponent: AccessError,
  beforeLoad: () =>
    cachedAuthGuard(async () => {
      // Both requests start together. The identity result still decides first, so its errors and redirect keep priority.
      const sessionRequest = authClient.getSession();
      sessionRequest.catch(() => {}); // surfaced below only when the identity is active
      const identity = await statusWithRetry();
      // The shell reads the same answer (`identityQueries.status`): hand it over, so a page load asks once.
      queryClient.setQueryData(identityQueries.status().queryKey, identity);
      if (identity.state !== "active") throw redirect({ to: "/login" });
      const session = await sessionRequest;
      if (!session.data) throw redirect({ to: "/login" });
      // A new account (not the person who set the server up, who has the first-run setup) sets up its own Chief and engine first.
      if (!isRootIdentity(identity)) {
        const onboarding = await call<{ preferences: { memberOnboarding?: string } }>(
          "/api/preferences",
        )
          .then((r) => r.preferences.memberOnboarding)
          .catch(() => undefined);
        if (onboarding === "pending") throw redirect({ to: "/onboarding", replace: true });
      }
      return { session, identity };
    }),
});

const RETRY_DELAYS_MS = [400, 1200];

// The status check is an idempotent GET, so transient network blips are retried before surfacing an error.
async function statusWithRetry() {
  for (const delay of RETRY_DELAYS_MS) {
    try {
      return await identityClient.status();
    } catch (error) {
      if (!(error instanceof IdentityRequestError) || error.code !== "IDENTITY_UNAVAILABLE")
        throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return identityClient.status();
}

function AccessError({ error, reset }: { error: unknown; reset: () => void }) {
  const { t } = useTranslation(["shell"]);
  const router = useRouter();
  const [retrying, setRetrying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const retry = () => {
    setRetrying(true);
    reset();
    void router.invalidate().finally(() => setRetrying(false));
  };

  // Recover on its own once the connection is back.
  useEffect(() => {
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  });

  return (
    <section className="mx-auto mt-16 flex w-full max-w-md flex-col items-center gap-6 rounded-xl border bg-card p-8 text-center">
      <Logo size={72} />
      <div className="space-y-2">
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight text-balance outline-none"
        >
          {t("access.title")}
        </h1>
        <p className="text-sm text-muted-foreground text-pretty">{t("access.body")}</p>
      </div>
      <p
        role="alert"
        className="flex w-full items-start gap-2 rounded-lg bg-destructive/10 p-3 text-left text-sm text-destructive"
      >
        <WarningIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{getIdentityError(error)}</span>
      </p>
      <div className="flex w-full flex-col gap-3">
        <Button onClick={retry} disabled={retrying} aria-busy={retrying} className="w-full">
          {retrying ? t("access.checking") : t("access.retry")}
        </Button>
        <Link
          to="/login"
          className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
        >
          {t("access.back")}
        </Link>
      </div>
      <p className="text-xs text-muted-foreground">{t("access.autoRetry")}</p>
    </section>
  );
}

function AuthLayout() {
  const { shell } = useRouteChrome();
  useLiveEvents();
  return (
    <SidebarDataProvider>
      {shell ? (
        <AppShell>
          <Outlet />
        </AppShell>
      ) : (
        <Outlet />
      )}
      <HarnessSignInDialog />
    </SidebarDataProvider>
  );
}
