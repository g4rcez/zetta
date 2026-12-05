import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { Logo } from "@/components/logo";
import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";

import { isAppUrl, signedOAuthQuery } from "./oauth";

const SCOPE_KEY = {
  "mcp:read": "identity:scope.mcpRead",
  "mcp:write": "identity:scope.mcpWrite",
  openid: "identity:scope.openid",
  profile: "identity:scope.profile",
  email: "identity:scope.email",
  offline_access: "identity:scope.offlineAccess",
} as const;
const isKnownScope = (scope: string): scope is keyof typeof SCOPE_KEY =>
  Object.hasOwn(SCOPE_KEY, scope);

type Client = { client_id: string; client_name?: string; client_uri?: string };
type State =
  | { kind: "loading" }
  | { kind: "ready"; client: Client }
  | { kind: "signed-out" }
  | { kind: "invalid" };

/**
 * An MCP client asks to act for the signed-in member. The client's name is its own claim, so the page also shows the host that
 * published it (the CIMD client id is an HTTPS URL on that host).
 */
export function OAuthConsent() {
  const { t } = useTranslation(["identity"]);
  const navigate = useNavigate();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get("client_id") ?? "";
  const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);

  const valid = !!clientId && !!signedOAuthQuery();
  const lookup = useQuery({
    queryKey: ["oauth", "public-client", clientId],
    queryFn: async (): Promise<State> => {
      const { data, error: failure } = await authClient.$fetch<Client>("/oauth2/public-client", {
        query: { client_id: clientId },
      });
      if (data) return { kind: "ready", client: data };
      return { kind: failure?.status === 401 ? "signed-out" : "invalid" };
    },
    enabled: valid,
    // The answer depends on the session, so nothing is kept.
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const state: State =
    !valid || lookup.isError ? { kind: "invalid" } : (lookup.data ?? { kind: "loading" });

  useEffect(() => {
    if (state.kind !== "loading") heading.current?.focus();
  }, [state.kind]);

  async function decide(accept: boolean) {
    setPending(true);
    setError(null);
    try {
      const { data } = await authClient.$fetch<{ url?: string }>("/oauth2/consent", {
        method: "POST",
        body: { accept, oauth_query: signedOAuthQuery() },
      });
      if (!data?.url) throw new Error("no redirect");
      if (isAppUrl(data.url)) {
        const url = new URL(data.url);
        await navigate({ href: url.pathname + url.search, replace: true });
      } else window.location.assign(data.url);
    } catch {
      setError(t("consent.unreachable"));
      setPending(false);
    }
  }

  return (
    <section className="mx-auto mt-16 w-full max-w-md space-y-6 rounded-xl border bg-card p-8 shadow-sm">
      <Logo size={56} className="mx-auto" />
      {state.kind === "loading" && (
        <p role="status" className="text-center text-sm text-muted-foreground">
          {t("consent.loading")}
        </p>
      )}
      {state.kind === "invalid" && (
        <>
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-center text-2xl font-semibold tracking-tight outline-none"
          >
            {t("consent.invalidTitle")}
          </h1>
          <p className="text-center text-sm text-muted-foreground">{t("consent.invalidBody")}</p>
        </>
      )}
      {state.kind === "signed-out" && (
        <>
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-center text-2xl font-semibold tracking-tight outline-none"
          >
            {t("consent.signedOutTitle")}
          </h1>
          <p className="text-center text-sm text-muted-foreground">{t("consent.signedOutBody")}</p>
          <Link
            to="/login"
            className="block text-center text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            {t("consent.goToSignIn")}
          </Link>
        </>
      )}
      {state.kind === "ready" && (
        <>
          <div className="space-y-2 text-center">
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-2xl font-semibold tracking-tight outline-none"
            >
              {state.client.client_name
                ? t("consent.title", { name: state.client.client_name })
                : t("consent.titleUnnamed")}
            </h1>
            <p className="text-sm text-muted-foreground">
              {/* The host is the client's claim: it goes in as an element, never into the message that is read for tags. */}
              <Trans
                t={t}
                i18nKey="consent.publisher"
                components={{
                  host: (
                    <span className="font-medium text-foreground">
                      {hostOf(state.client.client_id)}
                    </span>
                  ),
                }}
              />
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("consent.abilities")}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {scopes.map((scope) => (
                <li key={scope}>{isKnownScope(scope) ? t(SCOPE_KEY[scope]) : scope}</li>
              ))}
            </ul>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex gap-3">
            <Button
              variant="outline"
              className="flex-1"
              disabled={pending}
              onClick={() => void decide(false)}
            >
              {t("consent.deny")}
            </Button>
            <Button className="flex-1" disabled={pending} onClick={() => void decide(true)}>
              {pending ? t("consent.connecting") : t("consent.allow")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function hostOf(clientId: string) {
  try {
    return new URL(clientId).host;
  } catch {
    return clientId;
  }
}
