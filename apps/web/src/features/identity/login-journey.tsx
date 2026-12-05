import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui";
import { useCallback, useEffect, useRef, useState } from "react";

import SignInForm from "@/components/sign-in-form";
import SignUpForm from "@/components/sign-up-form";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { getIdentityError, identityClient, type IdentityStatus } from "@/lib/identity-client";

import { EnrollmentForm } from "./enrollment-form";
import { identityQueries } from "./identity-queries";
import { LanguageSelect } from "./language-select";

/** The sign-in screens, with a choice of language under them: a person who is not signed in has no account menu to pick it from. */
export function LoginJourney() {
  return (
    <div className="flex min-h-full flex-col">
      <LoginSteps />
      <LanguageSelect />
    </div>
  );
}

function LoginSteps() {
  const { t } = useTranslation(["identity"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { refetch: refreshSession } = authClient.useSession();
  const [identity, setIdentity] = useState<IdentityStatus | null>(null);
  const [showSignUp, setShowSignUp] = useState(false);
  const [token, setToken] = useState("");
  const [pending, setPending] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  // An existing account never re-runs the setup: "/" sends a signed-in person to the dashboard.
  const enter = useCallback(() => navigate({ to: "/", replace: true }), [navigate]);

  const checkStatus = useCallback(async () => {
    const status = await identityClient.status();
    qc.setQueryData(identityQueries.status().queryKey, status);
    setIdentity(status);
    if (status.state === "active") {
      setToken("");
      await enter();
    }
    return status;
  }, [enter, qc]);

  useEffect(() => {
    let alive = true;
    identityClient
      .status()
      .then(async (status) => {
        if (!alive) return;
        setIdentity(status);
        if (status.state === "anonymous") {
          const setup = await identityClient.setup().catch(() => ({ required: false }));
          if (alive && setup.required) await navigate({ to: "/onboarding", replace: true });
        }
        if (status.state === "active") await enter();
      })
      .catch((failure: unknown) => {
        if (alive) setError(getIdentityError(failure));
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [navigate, enter]);

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(getIdentityError(failure));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function authenticated(invitationToken?: string) {
    setIdentity(null);
    const invitationToAccept = invitationToken ?? token;
    if (invitationToken) setToken(invitationToken);
    await run(async () => {
      if (invitationToken) await refreshSession({ query: { disableCookieCache: true } });
      const status = await checkStatus();
      if (status.state === "anonymous") {
        setShowSignUp(false);
        setError(invitationToken ? t("journey.accountCreated") : t("journey.sessionUnconfirmed"));
      }
      if (status.state === "unenrolled" && invitationToAccept) {
        await identityClient.accept(invitationToAccept.trim());
        setToken("");
        await checkStatus();
      }
    });
  }

  const signOut = () =>
    run(async () => {
      const result = await authClient.signOut();
      if (result.error) throw new Error("Sign out failed");
      setToken("");
      setIdentity({ state: "anonymous" });
      setShowSignUp(false);
    });

  if (identity?.state === "unenrolled") {
    return (
      <EnrollmentForm
        token={token}
        onTokenChange={setToken}
        pending={pending}
        error={error}
        onSignOut={signOut}
        onRetry={() =>
          run(async () => {
            await checkStatus();
          })
        }
        onAccept={() =>
          run(async () => {
            await identityClient.accept(token.trim());
            setToken("");
            await checkStatus();
          })
        }
      />
    );
  }
  if (identity === null || identity.state === "active") {
    return (
      <section
        className="mx-auto mt-16 w-full max-w-md space-y-6 rounded-xl border bg-card p-8 shadow-sm"
        aria-busy={pending}
      >
        <h1 className="text-2xl font-bold">{t("journey.title")}</h1>
        {pending && <p role="status">{t("journey.checking")}</p>}
        {error && (
          <>
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    await checkStatus();
                  })
                }
              >
                {t("journey.retry")}
              </Button>
              <Button variant="ghost" disabled={pending} onClick={() => void signOut()}>
                {t("signOut")}
              </Button>
            </div>
          </>
        )}
      </section>
    );
  }
  return (
    <div>
      {error && (
        <p role="alert" className="mx-auto mt-6 max-w-md px-6 text-sm text-destructive">
          {error}
        </p>
      )}
      {showSignUp ? (
        <SignUpForm onAuthenticated={authenticated} onSwitchToSignIn={() => setShowSignUp(false)} />
      ) : (
        <SignInForm onAuthenticated={authenticated} onSwitchToSignUp={() => setShowSignUp(true)} />
      )}
    </div>
  );
}
