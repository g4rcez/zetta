import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@g4rcez/components/alert";
import { useState, type FormEvent } from "react";
import { toast } from "@/lib/notify";

import { Button, Checkbox, Input } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { authClient } from "@/lib/auth-client";
import { Section } from "./section";

/** What a person can do about each answer of the password endpoint. */
function passwordError(error: { code?: string; message?: string; status?: number }) {
  if (error.code === "INVALID_PASSWORD") return t("preferences:security.wrongCurrent");
  if (error.code === "PASSWORD_TOO_SHORT" || error.code === "PASSWORD_TOO_LONG")
    return t("preferences:security.limits");
  if (error.status === 429) return t("preferences:security.tooMany");
  return error.message || t("preferences:security.changeError");
}

export function SecuritySection() {
  const { t } = useTranslation(["preferences"]);
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [revoke, setRevoke] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(undefined);
    if (next.length < 8 || next.length > 128) return setError(t("security.limits"));
    if (next !== confirm) return setError(t("security.mismatch"));
    setBusy(true);
    try {
      const { error: failed } = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: revoke,
      });
      if (failed) return setError(passwordError(failed));
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success(t("security.changed"));
      await qc.invalidateQueries({ queryKey: ["profile", "sessions"] });
    } catch {
      // no-excuse-ok: catch -- show a fixed message at the user action boundary.
      setError(t("security.changeErrorOffline"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section id="security" title={t("security.title")} description={t("security.description")}>
      <form onSubmit={(e) => void submit(e)} className="max-w-md space-y-3">
        <Input
          title={t("security.current")}
          name="current-password"
          type="password"
          autoComplete="current-password"
          required
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <Input
          title={t("security.new")}
          name="new-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          value={next}
          onChange={(e) => setNext(e.target.value)}
        />
        <Input
          title={t("security.confirm")}
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={revoke} onChange={(e) => setRevoke(e.target.checked)} />
          {t("security.signOutOthers")}
        </label>
        {error && <Alert theme="danger">{error}</Alert>}
        <Button type="submit" disabled={busy}>
          {busy ? t("security.changing") : t("security.change")}
        </Button>
      </form>
    </Section>
  );
}
