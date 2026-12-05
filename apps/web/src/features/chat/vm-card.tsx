import { ActionHint } from "@/components/action-hint";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CircleNotchIcon, MonitorIcon } from "@phosphor-icons/react";

import { Button } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";

import { call } from "./chat-client";
import type { ComputerStep } from "./chat-rows";
import { VmDialog } from "../studio/vm-viewer";

/** How often the inline preview refreshes while the bot works; polls never stack behind a slow one. */
const PREVIEW_MS = 1500;

/** A small, view-only picture of the VM's screen, refreshed while `active`. Clicking it opens the full console. */
function LivePreview({
  vmId,
  active,
  onOpen,
}: {
  vmId: string;
  active: boolean;
  onOpen: () => void;
}) {
  const { t } = useTranslation(["chat"]);
  // A failed poll (the computer is booting or reconnecting) keeps the last frame, because `data` survives an error.
  const png = useQuery({
    queryKey: ["computer", "vms", vmId, "screenshot"],
    queryFn: () =>
      call<{ png: string }>(`/api/computer/vms/${encodeURIComponent(vmId)}/screenshot`).then(
        (r) => r.png,
      ),
    enabled: active,
    refetchInterval: PREVIEW_MS,
    retry: false,
    gcTime: 0,
  }).data;
  return (
    <ActionHint label={t("vm.open")}>
      <button
        type="button"
        onClick={onOpen}
        aria-label={t("vm.open")}
        className="relative block aspect-[16/10] w-full overflow-hidden rounded-md border bg-muted sm:w-72"
      >
        {/* No zoom: the card is a button that opens the live computer. */}
        {png ? (
          <img
            alt={t("vm.liveView")}
            src={`data:image/png;base64,${png}`}
            width={640}
            height={400}
            decoding="async"
            className="size-full object-cover object-top"
          />
        ) : (
          <span className="flex size-full items-center justify-center text-xs text-muted-foreground">
            <CircleNotchIcon
              aria-hidden="true"
              className="mr-1.5 size-3.5 animate-spin motion-reduce:animate-none"
            />
            {t("vm.starting")}
          </span>
        )}
        {active && (
          <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/60 px-1.5 py-0.5 text-xs font-medium uppercase tracking-wide text-white">
            <span
              aria-hidden="true"
              className="size-1.5 animate-pulse rounded-full bg-destructive motion-reduce:animate-none"
            />
            {t("vm.live")}
          </span>
        )}
      </button>
    </ActionHint>
  );
}

/**
 * Shown on a bot's message as soon as it starts using one of your computers. While it works: a live preview of the screen and the
 * steps it takes, newest first. Open it to watch full size, click along or take over.
 */
export function VmCard({
  vm,
  botName,
  working,
  steps = [],
}: {
  vm: { id: string; name: string };
  botName?: string;
  working: boolean;
  steps?: ComputerStep[];
}) {
  const { t } = useTranslation(["chat"]);
  const [open, setOpen] = useState(false);
  const recent = steps.slice(-5).reverse();
  return (
    <div
      className={
        working
          ? "flex max-w-[760px] flex-col gap-2 rounded-lg border bg-card p-2 text-sm"
          : "flex max-w-[760px] flex-col gap-2 text-xs text-muted-foreground"
      }
    >
      <div className="flex items-center gap-2">
        <MonitorIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <span className="mr-auto truncate">
          <Trans
            t={t}
            i18nKey={working ? "vm.using" : "vm.used"}
            values={{ name: vm.name }}
            components={{
              name: <strong className={working ? undefined : "font-medium text-foreground"} />,
            }}
          />
          {working && (
            <span
              className="ml-1 inline-block size-2 animate-pulse rounded-full bg-success align-middle motion-reduce:animate-none"
              aria-hidden="true"
            />
          )}
          {!working && steps.length > 0 && (
            <span className="text-muted-foreground"> {t("vm.steps", { count: steps.length })}</span>
          )}
        </span>
        <Button
          size={working ? "sm" : "xs"}
          variant={working ? "default" : "ghost"}
          onClick={() => setOpen(true)}
        >
          {working ? t("vm.watchLive") : t("vm.watch")}
        </Button>
      </div>
      {working && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <LivePreview vmId={vm.id} active={working && !open} onOpen={() => setOpen(true)} />
          <ol
            aria-label={t("vm.doing", { name: botName ?? t("vm.theBot") })}
            aria-live="polite"
            className="min-w-0 flex-1 space-y-1 text-xs"
          >
            {recent.length === 0 && <li className="text-muted-foreground">{t("vm.preparing")}</li>}
            {recent.map((s, i) => (
              <li
                key={`${s.at}:${i}`}
                className={
                  i === 0
                    ? "flex items-center gap-1.5 font-medium"
                    : "flex items-center gap-1.5 pl-5 text-muted-foreground"
                }
              >
                {i === 0 && (
                  <CircleNotchIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                  />
                )}
                <span className="truncate" title={s.step}>
                  {s.step}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      {open && <VmDialog vmId={vm.id} botName={botName} onClose={() => setOpen(false)} />}
    </div>
  );
}
