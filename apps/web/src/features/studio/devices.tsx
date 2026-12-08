import { Desktop } from "@phosphor-icons/react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { SearchBotPicker } from "@/components/bot-picker-pages";
import { LoadMore } from "@/components/load-more";
import { Button } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";

import { call, errorMessage } from "../chat/chat-client";
import { relativeTime } from "../shared/relative-time";
import { Badge, ConfirmButton } from "../shared/ui";
import { SharedWith } from "./machines";
import { computerQueries, useLoadError, type Device } from "./studio-queries";

// Not translated: the names of operating systems.
const PLATFORM: Record<Device["platform"], string> = {
  darwin: "Mac",
  linux: "Linux",
  win32: "Windows",
};

/**
 * Your own computers that run the Zetta desktop app and are signed in to this server. The app opens the connection (so nothing on your
 * computer is reachable from outside), and the bots you share a computer with can ask it to run a command or list a folder: the person at
 * that computer is asked first, unless they allowed the bot there.
 */
export function DevicesPanel({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const list = useInfiniteQuery(computerQueries.devices());
  const { error } = list;
  const devices = list.data && flatItems(list.data);
  useLoadError(error, onError);
  const [editing, setEditing] = useState<string>();
  const [draftBots, setDraftBots] = useState<string[]>([]);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const reload = () => qc.invalidateQueries({ queryKey: computerQueries.devices().queryKey });

  async function saveShare(device: Device) {
    setBusy(device.id);
    try {
      await call(`/api/devices/${device.id}`, "PATCH", { botIds: draftBots });
      setEditing(undefined);
      setNotice(
        draftBots.length
          ? t("devices.sharedWith", { name: device.name, count: draftBots.length })
          : t("devices.notShared", { name: device.name }),
      );
      await reload();
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  async function remove(device: Device) {
    try {
      await call(`/api/devices/${device.id}`, "DELETE");
      setNotice(t("devices.unpaired", { name: device.name }));
      await reload();
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  // Nothing paired: stay out of the way. The section appears once a desktop app has signed in and turned sharing on.
  if (!devices?.length) return null;
  return (
    <section className="space-y-3" aria-label={t("devices.title")}>
      <div>
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <Desktop size={18} aria-hidden />
          {t("devices.title")}
        </h3>
        <p className="text-xs text-muted-foreground">{t("devices.description")}</p>
      </div>
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
      <ul className="space-y-3">
        {devices.map((d) => (
          <li key={d.id} className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{d.name}</span>
              <Badge tone={d.online ? "success" : "neutral"}>
                {d.online ? t("devices.online") : t("devices.offline")}
              </Badge>
              <span className="text-xs text-muted-foreground">{PLATFORM[d.platform]}</span>
              {!d.online && d.lastSeenAt && (
                <span className="text-xs text-muted-foreground">
                  {t("devices.lastSeen", { when: relativeTime(d.lastSeenAt) })}
                </span>
              )}
              <span className="ml-auto flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDraftBots(d.botIds);
                    setEditing(editing === d.id ? undefined : d.id);
                  }}
                >
                  {t("devices.share")}
                </Button>
                <ConfirmButton
                  label={t("common:remove")}
                  question={t("devices.removeQuestion", { name: d.name })}
                  confirmLabel={t("common:remove")}
                  onConfirm={() => remove(d)}
                />
              </span>
            </div>
            {d.screen && (
              <Link
                to="/devices/$id/screen"
                params={{ id: d.id }}
                className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
              >
                {t("devices.seeScreen")}
              </Link>
            )}
            {d.sharesConnection && (
              <p className="text-xs text-muted-foreground">{t("devices.sharesConnection")}</p>
            )}
            {d.online && (
              <p className="text-xs text-muted-foreground">
                {d.ownerAccess ? t("devices.ownerOn") : t("devices.ownerOff")}
              </p>
            )}
            <SharedWith ids={d.botIds} />
            {editing === d.id && (
              <div className="space-y-3 border-l-2 pl-4">
                <p className="text-xs text-muted-foreground">
                  {t("devices.onlyPicked", { name: d.name })}
                </p>
                <SearchBotPicker selected={draftBots} onChange={setDraftBots} />
                <Button size="sm" disabled={busy === d.id} onClick={() => void saveShare(d)}>
                  {busy === d.id ? t("common:saving") : t("common:save")}
                </Button>
              </div>
            )}
          </li>
        ))}
        <LoadMore
          as="li"
          hasMore={list.hasNextPage}
          loading={list.isFetchingNextPage}
          onMore={() => void list.fetchNextPage()}
        />
      </ul>
    </section>
  );
}
