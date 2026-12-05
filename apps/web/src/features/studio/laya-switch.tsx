import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

import { layaModelFor } from "@zetta/core/laya-languages";

import { Button, Checkbox } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { identityQueries } from "../identity/identity-queries";
import {
  installationApi,
  installationQueries,
  type Installation,
} from "../onboarding/installation-api";
import { LAYA_LOCALES } from "./laya-locales";
import { LanguagePicker } from "./language-picker";
import { isRootIdentity } from "@/lib/identity-client";

/** The builtin Laya model setting of this installation; `undefined` while it loads. */
export function useLayaMode(): Installation["laya"] | undefined {
  const { data } = useQuery(installationQueries.get());
  return data?.laya;
}

/** Shown where a feature needs Laya and the administrator has not turned it on. */
export function LayaOffNote() {
  const { t } = useTranslation(["studio"]);
  const mode = useLayaMode();
  if (mode !== "off") return null;
  return (
    <p role="note" className="text-xs text-muted-foreground">
      <Trans
        t={t}
        i18nKey="laya.offNote"
        components={{
          decisions: <Link to="/studio/$tab" params={{ tab: "decisions" }} className="underline" />,
        }}
      />
    </p>
  );
}

const sameLanguages = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((tag, i) => tag === b[i]);

/**
 * The builtin Laya plugin: on or off, and the languages it must understand. English is always on. Any other language
 * selects the multilingual model, so the choice is a draft until the administrator presses the button (the download is 1.3–1.7 GB).
 */
export function LayaSwitch({
  onError,
  onChanged,
  className,
  submitLabel,
}: {
  onError: (message: string) => void;
  onChanged?: (settings: Installation) => void;
  className?: string;
  /** Label of the button that turns Laya on. */
  submitLabel?: string;
}) {
  const { t } = useTranslation(["studio", "common"]);
  const { data: saved } = useQuery(installationQueries.get());
  const { data: identity } = useQuery(identityQueries.status());
  const admin = isRootIdentity(identity);
  const [enabled, setEnabled] = useState(false);
  const [languages, setLanguages] = useState<string[]>(["en"]);
  const [busy, setBusy] = useState(false);
  // The switches are a draft: they follow the saved settings when those change (first load, save).
  useEffect(() => {
    if (!saved) return;
    setEnabled(saved.laya === "on");
    setLanguages(saved.layaLanguages);
  }, [saved]);
  const isOn = saved?.laya === "on";
  const dirty =
    saved !== undefined && enabled && (!isOn || !sameLanguages(languages, saved.layaLanguages));
  const model = layaModelFor(languages);
  async function save(patch: Partial<Pick<Installation, "laya" | "layaLanguages">>) {
    setBusy(true);
    try {
      // `installationApi.patch` puts the answer in the cache; the effect above updates the draft.
      const next = await installationApi.patch(patch);
      onChanged?.(next);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function toggle(on: boolean) {
    setEnabled(on);
    // Turning it off frees the memory and costs nothing, so it is saved at once. Turning it on waits for the button.
    if (!on && isOn) void save({ laya: "off" });
  }
  const locked = !admin || busy || saved === undefined;
  return (
    <section
      aria-label={t("laya.region")}
      className={`space-y-3 rounded-xl border bg-card p-5 ${className ?? ""}`}
    >
      <Checkbox checked={enabled} disabled={locked} onChange={(e) => toggle(e.target.checked)}>
        {t("laya.label")}
      </Checkbox>
      <p className="text-sm text-muted-foreground">{t("laya.description")}</p>
      {enabled && (
        <div className="space-y-3">
          <LanguagePicker
            fixed={["en"]}
            value={languages.filter((tag) => tag !== "en")}
            onChange={(tags) => setLanguages(["en", ...tags])}
            locales={LAYA_LOCALES}
            disabled={locked}
          />
          <p className="text-xs text-muted-foreground">
            {model === "english" ? t("laya.englishOnly") : t("laya.multilingual")}
          </p>
          {dirty && (
            <Button
              type="button"
              size="sm"
              disabled={locked}
              onClick={() => void save({ laya: "on", layaLanguages: languages })}
            >
              {busy
                ? t("common:saving")
                : isOn
                  ? t("laya.saveLanguages")
                  : (submitLabel ?? t("common:save"))}
            </Button>
          )}
        </div>
      )}
      {saved !== undefined && !admin && (
        <p className="text-xs text-muted-foreground">{t("askAdmin")}</p>
      )}
    </section>
  );
}
