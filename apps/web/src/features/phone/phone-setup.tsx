import { CaretRightIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import type { PhoneProviderId } from "@zetta/core/phone";

import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { installationQueries } from "../onboarding/installation-api";
import { PhoneAccessSettings } from "./phone-access-settings";
import { PhoneAdvanced } from "./phone-advanced";
import { isOn, type PublicAddress } from "./phone-settings-model";
import { ProviderCard } from "./provider-card";
import { phoneSetupApi, usePhoneSettings, type PhoneSetupApi } from "./use-phone-settings";
import type { Installation } from "../onboarding/installation-api";

const PROVIDERS: readonly PhoneProviderId[] = ["telnyx", "twilio"];

function AboutCosts() {
  const { t } = useTranslation(["phone"]);
  return (
    <details className="group text-sm">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <CaretRightIcon
          aria-hidden
          weight="bold"
          className="size-3 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {t("setup.aboutCosts")}
      </summary>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-pretty text-muted-foreground">
        <li>{t("setup.costs.own")}</li>
        <li>{t("setup.costs.holder")}</li>
        <li>{t("setup.costs.brazil")}</li>
        <li>{t("setup.costs.recording")}</li>
      </ul>
    </details>
  );
}

type SetupProps = { saved: Installation; api: PhoneSetupApi; publicAddress: PublicAddress };

function PhoneSetupBody({ saved, api, publicAddress }: SetupProps) {
  const { t } = useTranslation(["phone"]);
  const settings = usePhoneSettings(saved, api, publicAddress);
  const ready = PROVIDERS.filter((id) => isOn(saved, id));
  return (
    <div className="space-y-6">
      <AboutCosts />
      <div className="grid gap-4 md:grid-cols-2">
        {PROVIDERS.map((id) => (
          <ProviderCard key={id} provider={id} saved={saved} settings={settings} />
        ))}
      </div>
      {ready.length === 0 ? (
        <p className="text-sm text-pretty text-muted-foreground">{t("setup.connectFirst")}</p>
      ) : (
        <>
          <PhoneAccessSettings settings={settings} ready={ready} />
          <PhoneAdvanced settings={settings} />
        </>
      )}
    </div>
  );
}

type PhoneSetupProps = { api?: PhoneSetupApi; publicAddress?: PublicAddress };

/**
 * The phone setup of a workspace, for its administrators: the two provider cards, who can ask, and the limits. `publicAddress` says
 * whether this person also runs the server, whose public address both providers call back on.
 */
export function PhoneSetup({ api = phoneSetupApi, publicAddress = "own" }: PhoneSetupProps) {
  const { t } = useTranslation(["common"]);
  const saved = useQuery(installationQueries.get());
  if (saved.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(saved.error)}
      </p>
    );
  if (!saved.data)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("loading")}
      </p>
    );
  return <PhoneSetupBody saved={saved.data} api={api} publicAddress={publicAddress} />;
}

/** Where the setup lives, for a place that cannot hold it (the Chief's installation card in chat). Plain text: the card can be shown where no router is. */
export function PhoneSetupLink() {
  const { t } = useTranslation(["phone"]);
  return (
    <section className="space-y-1" aria-label={t("setup.linkTitle")}>
      <h3 className="text-sm font-medium">{t("setup.linkTitle")}</h3>
      <p className="text-xs text-pretty text-muted-foreground">{t("setup.linkBody")}</p>
    </section>
  );
}
