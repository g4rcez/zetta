import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { refreshBotStatus, useBotStatus } from "../bots/status";
import { errorMessage, type SignInNeed } from "../chat/chat-client";
import { useBot } from "../chat/use-bots";
import { Modal } from "../shared/ui";
import { EngineAccountArea } from "./agent-accounts";
import { engineAccountsApi, engineAccountsQueries } from "./engine-accounts-api";
import { engineName } from "./engine-choices";
import { EngineInstallFor } from "./engine-setup";
import { askToSignIn, closeSignInPrompt, onSignInPrompt, signInPrompt } from "./sign-in-prompt";

const BODY_KEY = {
  connect: "engineAccounts:disconnected.connect",
  choose_account: "engineAccounts:disconnected.chooseAccount",
  choose_key: "engineAccounts:disconnected.chooseKey",
  owner: "engineAccounts:disconnected.owner",
  computer: "engineAccounts:disconnected.computer",
} as const satisfies Record<SignInNeed["fix"], string>;

function SignInTo({ botId }: { botId: string }) {
  const { t } = useTranslation(["engineAccounts"]);
  const qc = useQueryClient();
  const { bot } = useBot(botId);
  const status = useBotStatus(botId);
  // What was wrong when the dialog opened stays on screen: the status can blink away while a read is on its way.
  const [need] = useState(status?.signIn);
  const mended = !need || status?.signIn === null;
  useEffect(() => {
    if (mended) closeSignInPrompt();
  }, [mended]);
  if (!need) return null;
  const engine = engineName(need.engine);

  /** The account just connected is the one to use: the one before it was refused, for this bot and for the person's others. */
  async function switchTo(accountId: string) {
    try {
      await engineAccountsApi.setDefault(accountId);
      const choice = await qc.fetchQuery({ ...engineAccountsQueries.choice(botId), staleTime: 0 });
      if (choice.accountId && choice.accountId !== accountId)
        await engineAccountsApi.saveChoice(botId, { accountId });
    } catch (e) {
      toast.error(errorMessage(e));
    }
    await refreshBotStatus();
  }

  return (
    <Modal title={t("disconnected.title", { engine })} onClose={closeSignInPrompt}>
      {bot && <BotIdentity bot={bot} />}
      <p className="text-pretty text-muted-foreground">
        {t(BODY_KEY[need.fix], { engine, name: bot?.name ?? "" })}
      </p>
      {need.fix === "connect" && (
        <>
          <EngineInstallFor engine={need.engine} />
          <EngineAccountArea
            engine={need.engine}
            label={engine}
            onConnected={(id) => void switchTo(id)}
          />
        </>
      )}
      {(need.fix === "choose_account" || need.fix === "choose_key") && (
        <Link
          to="/bots/$botId/settings"
          params={{ botId }}
          onClick={() => {
            // Leaving for the settings, not for the chat.
            askToSignIn(botId);
            closeSignInPrompt();
          }}
          className="w-fit font-medium text-primary underline underline-offset-2"
        >
          {t("disconnected.openSettings")}
        </Link>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={closeSignInPrompt}>
        {t("disconnected.later")}
      </Button>
    </Modal>
  );
}

/** Mounted once in the signed-in layout: the sign-in a disconnected bot asks for (`openBot`). */
export function HarnessSignInDialog() {
  const prompt = useSyncExternalStore(onSignInPrompt, signInPrompt, () => null);
  return prompt ? <SignInTo key={prompt.botId} botId={prompt.botId} /> : null;
}
