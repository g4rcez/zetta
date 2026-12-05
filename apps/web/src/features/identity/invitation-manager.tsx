import { useForm } from "@tanstack/react-form";
import type { InviteRole, WorkspaceRole } from "@zetta/core/workspace";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import type { BotFilters } from "../chat/use-bots";
import { Button, Input, Select } from "@/components/ui";
import { useEffect, useRef, useState } from "react";
import z from "zod";

import { getIdentityError, identityClient, type IssuedInvitation } from "@/lib/identity-client";

import { AuthField } from "./auth-field";
import { useTimeFormat } from "@/features/preferences/preferences";
import { formatDateTime } from "@/features/preferences/time-format";
import { useTranslation } from "@/i18n";

type DisplayedInvitation = Omit<IssuedInvitation, "token"> & { token: string | null };

const ONLY_MEMBER: readonly InviteRole[] = ["member"];
const MINE: BotFilters = { owner: "me" };
const ROLE_KEY = {
  owner: "identity:role.owner",
  admin: "identity:role.admin",
  member: "identity:role.member",
} as const satisfies Record<WorkspaceRole, string>;
const ROLE_HELP_KEY = {
  member: "identity:roleHelp.member",
  admin: "identity:roleHelp.admin",
} as const satisfies Record<InviteRole, string>;

/** `onChange` runs after an invitation is created or revoked, so a list of pending invitations can reload. */
export function InvitationManager({
  onChange,
  cancelledId,
  roles = ONLY_MEMBER,
  offerChief = false,
}: {
  onChange?: () => void;
  /** An invitation cancelled elsewhere (the pending list). If it is the one shown here, this form lets go of it. */
  cancelledId?: string | undefined;
  /** The roles this person may give. With one role there is nothing to choose. */
  roles?: readonly InviteRole[];
  /** The person has bots of their own: one of them can become the new person's Chief. */
  offerChief?: boolean;
} = {}) {
  const { t } = useTranslation(["identity"]);
  const tf = useTimeFormat();
  const [invitation, setInvitation] = useState<DisplayedInvitation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [revoking, setRevoking] = useState(false);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const issueHeading = useRef<HTMLHeadingElement>(null);
  const revokeButton = useRef<HTMLButtonElement>(null);
  const mutationInFlight = useRef(false);
  useEffect(() => {
    if (cancelledId && invitation?.invitationId === cancelledId) {
      setInvitation(null);
      setFeedback(t("invite.revoked"));
    }
  }, [cancelledId, invitation?.invitationId, t]);
  useEffect(() => {
    if (invitation?.token) resultHeading.current?.focus();
  }, [invitation?.token]);

  const form = useForm({
    defaultValues: {
      intendedEmail: "",
      intendedUserId: "",
      role: "member" as InviteRole,
      // Empty: no bot is shared, and Zetta creates a Chief that belongs to the new person.
      chiefBotId: "",
    },
    validators: {
      onSubmit: z.object({
        intendedEmail: z.email(t("invite.emailRequired")),
        intendedUserId: z.string(),
        role: z.enum(["admin", "member"]),
        chiefBotId: z.string(),
      }),
    },
    onSubmit: async ({ value }) => {
      if (mutationInFlight.current || invitation) return;
      mutationInFlight.current = true;
      setError(null);
      setFeedback("");
      try {
        const userId = value.intendedUserId.trim();
        const result = await identityClient.issue({
          intendedEmail: value.intendedEmail,
          ...(userId ? { intendedUserId: userId } : {}),
          ...(value.role === "member" ? {} : { role: value.role }),
          ...(value.chiefBotId ? { chiefBotId: value.chiefBotId } : {}),
        });
        setInvitation(result);
        setFeedback(t("invite.createdCopy"));
        onChange?.();
      } catch (failure) {
        setError(t("invite.lostResponse", { error: getIdentityError(failure) }));
      } finally {
        mutationInFlight.current = false;
      }
    },
  });

  async function revoke() {
    if (!invitation || mutationInFlight.current) return;
    mutationInFlight.current = true;
    setRevoking(true);
    setError(null);
    try {
      await identityClient.revoke(invitation.invitationId);
      setInvitation(null);
      setFeedback(t("invite.revoked"));
      onChange?.();
      issueHeading.current?.focus();
    } catch (failure) {
      setError(getIdentityError(failure));
    } finally {
      mutationInFlight.current = false;
      setRevoking(false);
    }
  }

  async function copy() {
    if (!invitation?.token) return;
    try {
      await navigator.clipboard.writeText(invitation.token);
      setFeedback(t("invite.copied"));
    } catch {
      setFeedback(t("invite.copyUnavailable"));
    }
  }

  return (
    <section
      className="max-w-md space-y-5 border border-border p-4"
      aria-labelledby="invitations-heading"
    >
      <div className="space-y-2">
        <h2
          id="invitations-heading"
          ref={issueHeading}
          tabIndex={-1}
          className="text-lg font-semibold"
        >
          {t("invite.title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("invite.intro")}</p>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
      >
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(pending) => (
            <fieldset
              disabled={pending || revoking || invitation !== null}
              className="space-y-4"
              aria-busy={pending}
            >
              <form.Field name="intendedEmail">
                {(field) => (
                  <AuthField
                    id="invited-email"
                    name={field.name}
                    label={t("invite.email")}
                    type="email"
                    autoComplete="off"
                    required
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    errors={field.state.meta.errors.map((issue) => issue?.message)}
                  />
                )}
              </form.Field>
              <form.Field name="intendedUserId">
                {(field) => (
                  <AuthField
                    id="invited-user"
                    name={field.name}
                    label={t("invite.userId")}
                    autoComplete="off"
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(event) => field.handleChange(event.target.value)}
                    errors={field.state.meta.errors.map((issue) => issue?.message)}
                  />
                )}
              </form.Field>
              {roles.length > 1 && (
                <form.Field name="role">
                  {(field) => (
                    <div className="space-y-1">
                      <Select
                        title={t("invite.role")}
                        name={field.name}
                        required={false}
                        value={field.state.value}
                        options={roles.map((role) => ({
                          value: role,
                          label: t(ROLE_KEY[role]),
                        }))}
                        onChange={(event) => field.handleChange(event.target.value as InviteRole)}
                      />
                      <p className="text-xs text-muted-foreground">
                        {t(ROLE_HELP_KEY[field.state.value])}
                      </p>
                    </div>
                  )}
                </form.Field>
              )}
              {offerChief && (
                <form.Field name="chiefBotId">
                  {(field) => (
                    <div className="space-y-1">
                      <SearchBotSelect
                        label={t("invite.chief")}
                        name={field.name}
                        placeholder={t("invite.ownChief")}
                        filters={MINE}
                        value={field.state.value}
                        onChange={(botId) => field.handleChange(botId)}
                      />
                      <p className="text-xs text-muted-foreground">
                        {field.state.value ? t("invite.chiefShared") : t("invite.chiefEmpty")}
                      </p>
                    </div>
                  )}
                </form.Field>
              )}
              <Button type="submit" disabled={pending || revoking || invitation !== null}>
                {pending ? t("invite.creating") : t("invite.create")}
              </Button>
            </fieldset>
          )}
        </form.Subscribe>
      </form>
      {invitation && (
        <div className="space-y-3 border-t border-border pt-4" aria-busy={revoking}>
          <h3 ref={resultHeading} tabIndex={-1} className="font-semibold">
            {t("invite.created")}
          </h3>
          <p className="break-all text-sm">{t("invite.id", { id: invitation.invitationId })}</p>
          <p className="text-sm">
            {t("invite.expires")}{" "}
            <time dateTime={invitation.expiresAt}>{formatDateTime(invitation.expiresAt, tf)}</time>
          </p>
          {invitation.token ? (
            <>
              <p className="text-sm text-muted-foreground">{t("invite.shownOnce")}</p>
              <Input
                title={t("invitationToken")}
                id="issued-token"
                autoComplete="off"
                spellCheck={false}
                readOnly
                value={invitation.token}
                onFocus={(event) => event.target.select()}
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" disabled={revoking} onClick={() => void copy()}>
                  {t("invite.copy")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={revoking}
                  onClick={() => {
                    setInvitation({ ...invitation, token: null });
                    setFeedback(t("invite.hiddenStillRevocable"));
                    revokeButton.current?.focus();
                  }}
                >
                  {t("invite.hide")}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">{t("invite.hidden")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={revokeButton}
              variant="destructive"
              disabled={revoking}
              onClick={() => void revoke()}
            >
              {revoking ? t("invite.revoking") : t("invite.revoke")}
            </Button>
            {!invitation.token && (
              <Button
                variant="outline"
                disabled={revoking}
                onClick={() => {
                  setInvitation(null);
                  setFeedback(t("invite.finished"));
                  issueHeading.current?.focus();
                }}
              >
                {t("invite.finish")}
              </Button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(pending) => (
          <p role="status" className="text-sm">
            {pending
              ? t("invite.statusCreating")
              : revoking
                ? t("invite.statusRevoking")
                : feedback}
          </p>
        )}
      </form.Subscribe>
    </section>
  );
}
