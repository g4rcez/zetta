import { useForm } from "@tanstack/react-form";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui";
import { useEffect, useRef, useState } from "react";
import z from "zod";

import { AuthCard, AuthError } from "@/features/identity/auth-card";
import { AuthField } from "@/features/identity/auth-field";
import { isAppUrl, signedOAuthQuery } from "@/features/identity/oauth";
import { useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";

export default function SignInForm({
  onSwitchToSignUp,
  onAuthenticated,
}: {
  onSwitchToSignUp: () => void;
  onAuthenticated: () => Promise<void>;
}) {
  const { t } = useTranslation(["shell"]);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const form = useForm({
    defaultValues: { email: "", password: "" },
    validators: {
      onSubmit: z.object({
        email: z.email(t("form.invalidEmail")),
        password: z.string().min(1, t("signIn.passwordRequired")),
      }),
    },
    onSubmit: async ({ value }) => {
      setError(null);
      try {
        const oauthQuery = signedOAuthQuery();
        const result = await authClient.signIn.email({
          ...value,
          ...(oauthQuery && { oauth_query: oauthQuery }),
        });
        if (result.error) {
          setError(t("signIn.failed"));
          return;
        }
        // Signing in for an MCP client: the API answers with the next step (consent here, or the client's callback).
        const next = oauthQuery ? (result.data as { url?: string } | null)?.url : undefined;
        if (next) {
          if (isAppUrl(next)) {
            const url = new URL(next);
            await navigate({ href: url.pathname + url.search, replace: true });
          } else window.location.assign(next);
          return;
        }
        await onAuthenticated();
      } catch {
        setError(t("signIn.offline"));
      }
    },
  });
  return (
    <AuthCard title={t("signIn.title")} description={t("signIn.description")} headingRef={heading}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(pending) => (
            <fieldset disabled={pending} className="flex flex-col gap-5" aria-busy={pending}>
              <form.Field name="email">
                {(field) => (
                  <AuthField
                    id="signin-email"
                    name={field.name}
                    label={t("form.email")}
                    type="email"
                    autoComplete="username"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    errors={field.state.meta.errors.map((issue) => issue?.message)}
                  />
                )}
              </form.Field>
              <form.Field name="password">
                {(field) => (
                  <AuthField
                    id="signin-password"
                    name={field.name}
                    label={t("form.password")}
                    type="password"
                    autoComplete="current-password"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    errors={field.state.meta.errors.map((issue) => issue?.message)}
                  />
                )}
              </form.Field>
              {error && <AuthError>{error}</AuthError>}
              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? t("signIn.submitting") : t("signIn.submit")}
              </Button>
              <p role="status" className="sr-only">
                {pending ? t("signIn.status") : ""}
              </p>
            </fieldset>
          )}
        </form.Subscribe>
      </form>
      <p className="border-t pt-6 text-center text-sm text-muted-foreground">
        {t("signIn.haveInvitation")}{" "}
        <Button
          type="button"
          variant="link"
          className="inline-flex h-auto min-h-0 !p-0 align-baseline"
          onClick={onSwitchToSignUp}
        >
          {t("signIn.createAccount")}
        </Button>
      </p>
    </AuthCard>
  );
}
