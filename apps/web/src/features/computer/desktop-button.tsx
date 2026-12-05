import { ActionHint } from "@/components/action-hint";
import { useState } from "react";
import { CircleNotchIcon, MonitorIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { fetchAllPages } from "@/lib/page";
import { call, errorMessage } from "../chat/chat-client";
import { VmDialog, vmError } from "../studio/vm-viewer";

type Vm = { id: string; name: string; status: string };

/** Header icon for a bot with desktop access: starts the user's default computer when it is stopped, then opens its live console. */
export function DesktopButton({
  botName,
  onError,
}: {
  botName: string;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation(["computer"]);
  const [vmId, setVmId] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function connect() {
    if (busy) return;
    setBusy(true);
    try {
      const vms = await fetchAllPages<Vm>("/api/computer/vms");
      const mine = vms.find((v) => v.name === "Default") ?? vms[0];
      setVmId(
        mine && mine.status === "running"
          ? mine.id
          : (await call<{ vm: Vm }>("/api/computer/vms/default/start", "POST")).vm.id,
      );
    } catch (e) {
      onError(vmError(e) || errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <ActionHint label={t("connect", { name: botName })} side="bottom">
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t("connect", { name: botName })}

          disabled={busy}
          onClick={() => void connect()}
        >
          {busy ? (
            <CircleNotchIcon className="animate-spin motion-reduce:animate-none" />
          ) : (
            <MonitorIcon />
          )}
        </Button>
      </ActionHint>
      {vmId && <VmDialog vmId={vmId} botName={botName} onClose={() => setVmId(undefined)} />}
    </>
  );
}
