import { useQuery } from "@tanstack/react-query";
import { DEFAULT_WAHA_URL } from "@zetta/core/waha";
import { useEffect, useState, type FormEvent } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { identityQueries } from "../identity/identity-queries";
import {
  installationApi,
  installationQueries,
  type Installation,
  type WahaTest,
} from "../onboarding/installation-api";
import { isWorkspaceAdmin } from "@/lib/identity-client";
import { FormMessage, KeyActions, Note, useKeyForm } from "./key-form";

const KEY_NOTE = {
  none: "studio:waha.keyNone",
  set: "studio:key.set",
  unavailable: "studio:key.unavailable",
} as const satisfies Record<NonNullable<Installation["wahaKey"]>, string>;

/**
 * The WhatsApp server (WAHA) every person shares who uses WhatsApp without a server of their own. An empty address means there is none;
 * the key is write-only: sealed in the browser, stored encrypted, never shown again. A person's own server, typed in their plugin
 * settings, always wins and never receives this key.
 */
export function WahaForm({
  address,
  keyState,
  admin,
  onSaveAddress,
  onSaveKey,
  onRemoveKey,
  onTest,
}: {
  /** The saved address; empty means there is no shared server. */
  address: string;
  keyState: NonNullable<Installation["wahaKey"]>;
  admin: boolean;
  onSaveAddress: (address: string) => Promise<void>;
  onSaveKey: (secret: string) => Promise<void>;
  onRemoveKey: () => Promise<void>;
  onTest: () => Promise<WahaTest>;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const [draft, setDraft] = useState(address);
  const form = useKeyForm(onSaveKey);
  const { secret, setSecret, busy, message, clearMessage, run } = form;
  useEffect(() => setDraft(address), [address]);
  const dirty = draft.trim() !== address.trim();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(
      "save",
      () => onSaveAddress(draft.trim()),
      () => t("form.saved"),
    );
  }

  if (!admin)
    return (
      <section className="space-y-1" aria-label={t("waha.region")}>
        <h3 className="text-sm font-medium">{t("waha.region")}</h3>
        <Note>{t("waha.member")}</Note>
      </section>
    );

  return (
    <form onSubmit={submit} className="space-y-4" aria-label={t("waha.region")}>
      <h3 className="text-sm font-medium">{t("waha.region")}</h3>
      <Note>{t("waha.intro")}</Note>
      <Input
        title={t("waha.address")}
        name="wahaUrl"
        autoComplete="off"
        value={draft}
        placeholder={DEFAULT_WAHA_URL}
        onChange={(e) => {
          clearMessage();
          setDraft(e.target.value);
        }}
      />
      <Note>{t("waha.addressHelp", { url: DEFAULT_WAHA_URL })}</Note>
      <div className="space-y-2">
        <Input
          title={t("waha.serverKey")}
          name="wahaKey"
          type="password"
          autoComplete="off"
          value={secret}
          placeholder={keyState === "set" ? t("key.isSet") : t("waha.keyPlaceholder")}
          onChange={(e) => setSecret(e.target.value)}
        />
        <KeyActions
          form={form}
          isSet={keyState === "set"}
          minLength={1}
          note={t(KEY_NOTE[keyState])}
          onRemoveKey={onRemoveKey}
        />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        <FormMessage message={message} />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy !== undefined || dirty}
          title={dirty ? t("waha.testDirty") : t("waha.testTitle")}
          onClick={() =>
            void run("test", onTest, (r) => ({
              kind: r.ok ? "ok" : "error",
              text: r.message ?? (r.ok ? t("form.works") : t("form.notWorks")),
            }))
          }
        >
          {busy === "test" ? t("form.testing") : t("form.test")}
        </Button>
        <Button type="submit" size="sm" disabled={busy !== undefined || !dirty}>
          {t("common:save")}
        </Button>
      </div>
    </form>
  );
}

/** The shared WhatsApp server of this installation, for Studio. */
export function WahaSettings() {
  const { data: saved } = useQuery(installationQueries.get());
  const { data: identity } = useQuery(identityQueries.status());
  const admin = isWorkspaceAdmin(identity);
  if (!saved) return null;
  return (
    <WahaForm
      address={saved.wahaUrl ?? ""}
      keyState={saved.wahaKey ?? "none"}
      admin={admin}
      onSaveAddress={async (value) => void (await installationApi.patch({ wahaUrl: value }))}
      onSaveKey={async (secret) => void (await installationApi.saveWahaKey(secret))}
      onRemoveKey={async () => void (await installationApi.removeWahaKey())}
      onTest={() => installationApi.testWaha()}
    />
  );
}
