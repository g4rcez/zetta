import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { call, sendSealed } from "../chat/chat-client";

import { ConfirmButton } from "../shared/ui";
import {
  computerQueries,
  useLoadError,
  type ComputerDriver,
  type ComputerOsId,
  type Vm,
} from "./studio-queries";
import { VmDialog, vmError } from "./vm-viewer";
import { formText } from "../shared/form-data";

type Doing = "starting" | "stopping" | "deleting" | "creating" | "switching";
const DOING_KEY = {
  starting: "studio:desktop.doing.starting",
  stopping: "studio:desktop.doing.stopping",
  deleting: "studio:desktop.doing.deleting",
  creating: "studio:desktop.doing.creating",
  switching: "studio:desktop.doing.switching",
} as const satisfies Record<Doing, string>;

/** Your persistent computers: the default one plus any a bot asked for and you approved. Sign-ins made here stay until you delete it. */
export function VmPanel({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const { data: vms, error } = useQuery(computerQueries.vms());
  const { data: caps } = useQuery(computerQueries.capabilities());
  const drivers = caps?.targets?.vm ?? [];
  /** Drivers installed for this computer's own desktop (agent-desktop, Cua). */
  const localDrivers = caps?.targets?.local ?? [];
  const driversFor = (target: string | undefined) => (target === "local" ? localDrivers : drivers);
  const systems = caps?.os ?? [];
  const creatable = systems.filter((o) => o.available);
  const remoteOffered = (caps?.targets?.cua?.length ?? 0) > 0;
  // This machine's own desktop: offered only when Zetta runs on it (a local install with agent-desktop).
  const hostOffered = (caps?.targets?.local?.length ?? 0) > 0;
  const vmOffered = drivers.length > 0;
  const [draft, setDraft] = useState<{
    name: string;
    driver: ComputerDriver;
    os: ComputerOsId;
    type: "vm" | "cua" | "local";
  }>({
    name: "",
    driver: "cua",
    os: "debian",
    type: "vm",
  });
  const remote = remoteOffered && draft.type === "cua";
  useLoadError(error, onError, vmError);
  const [open, setOpen] = useState<string>();
  const [busy, setBusy] = useState<{ id: string; doing: Doing }>();
  const load = () => qc.invalidateQueries({ queryKey: computerQueries.vms().queryKey });
  const run = async (id: string, doing: Doing, work: () => Promise<unknown>) => {
    setBusy({ id, doing });
    try {
      await work();
    } catch (e) {
      onError(vmError(e));
    } finally {
      setBusy(undefined);
      await load();
    }
  };
  const list = vms?.length
    ? vms
    : [
        {
          id: "default",
          // Not translated: the server's own name for the default computer (the console compares it).
          name: "Default",
          kind: "default",
          target: "vm",
          driver: "cua",
          os: "debian",
          purpose: null,
          createdByBotId: null,
          status: "stopped",
          control: "agent",
          epoch: 0,
        } satisfies Vm,
      ];
  return (
    <section aria-label={t("desktop.title")} className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-medium">{t("desktop.title")}</h2>
      <p className="text-xs text-muted-foreground">{t("desktop.description")}</p>
      <ul className="divide-y rounded-lg border">
        {list.map((vm) => (
          <li key={vm.id} className="space-y-2 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{vm.name}</strong>
              {vm.kind === "default" && (
                <span className="text-xs text-muted-foreground">{t("desktop.default")}</span>
              )}
              {creatable.length > 1 && (
                <span className="text-xs text-muted-foreground">
                  {systems.find((o) => o.id === vm.os)?.label ?? vm.os}
                </span>
              )}
              {vm.target === "local" ? (
                <span className="text-xs text-muted-foreground">
                  {t("desktop.thisComputer")}
                  {/* Not translated: driver names. */}
                  {localDrivers.length > 1 && ` · ${vm.driver === "cua" ? "Cua" : "agent-desktop"}`}
                </span>
              ) : vm.target === "cua" ? (
                <span className="break-all text-xs text-muted-foreground">
                  {t("desktop.remoteAt", { endpoint: vm.endpoint ?? "" })}
                </span>
              ) : (
                drivers.length > 1 &&
                vm.os !== "android" && (
                  <span className="text-xs text-muted-foreground">
                    {/* Not translated: driver names. */}
                    {vm.driver === "cua" ? "Cua" : "agent-desktop"}
                  </span>
                )
              )}
              <span className="text-xs text-muted-foreground">
                {vm.status === "running"
                  ? t("desktop.status.running")
                  : vm.status === "failed"
                    ? t("desktop.status.failed")
                    : t("desktop.status.stopped")}
              </span>
              {vm.purpose && (
                <span className="truncate text-xs text-muted-foreground">· {vm.purpose}</span>
              )}
              <span className="ml-auto flex items-center gap-1">
                {driversFor(vm.target).length > 1 &&
                  vm.target !== "cua" &&
                  vm.os !== "android" &&
                  vm.status !== "running" &&
                  vm.id !== "default" && (
                    <Select
                      title={t("desktop.driverFor", { name: vm.name })}
                      hiddenLabel
                      required={false}
                      value={vm.driver}
                      disabled={busy?.id === vm.id}
                      onChange={(e) =>
                        void run(vm.id, "switching", () =>
                          call(`/api/computer/vms/${vm.id}`, "PATCH", { driver: e.target.value }),
                        )
                      }
                      options={driversFor(vm.target).map((d) => ({
                        value: d,
                        // Not translated: driver names.
                        label: d === "cua" ? "Cua" : "agent-desktop",
                      }))}
                    />
                  )}
                {vm.status === "running" ? (
                  <>
                    {vm.target !== "cua" && (
                      <Button size="sm" variant="outline" onClick={() => setOpen(vm.id)}>
                        {t("desktop.open")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy?.id === vm.id}
                      onClick={() =>
                        void run(vm.id, "stopping", () =>
                          call(`/api/computer/vms/${vm.id}/stop`, "POST").then(() =>
                            setOpen(undefined),
                          ),
                        )
                      }
                    >
                      {t("desktop.stop")}
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy?.id === vm.id}
                    onClick={() =>
                      void run(vm.id, "starting", async () => {
                        const r = await call<{ vm: Vm }>(
                          vm.id === "default"
                            ? "/api/computer/vms/default/start"
                            : `/api/computer/vms/${vm.id}/start`,
                          "POST",
                        );
                        if (r.vm.target !== "cua") setOpen(r.vm.id);
                      })
                    }
                  >
                    {busy?.id === vm.id ? t(DOING_KEY[busy.doing]) : t("desktop.start")}
                  </Button>
                )}
                {vm.id !== "default" && (
                  <ConfirmButton
                    label={t("common:delete")}
                    question={t(
                      vm.target === "cua" ? "desktop.deleteRemote" : "desktop.deleteQuestion",
                      { name: vm.name },
                    )}
                    confirmLabel={t("common:delete")}
                    onConfirm={() =>
                      run(vm.id, "deleting", () =>
                        call(`/api/computer/vms/${vm.id}`, "DELETE").then(() => setOpen(undefined)),
                      )
                    }
                  />
                )}
              </span>
            </div>
            {open === vm.id && (
              <VmDialog
                vmId={vm.id}
                onClose={() => {
                  setOpen(undefined);
                  void load();
                }}
              />
            )}
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          // React clears `currentTarget` after the first await, so the form is kept here.
          const form = e.currentTarget;
          const name = draft.name.trim();
          if (!name) return;
          const f = new FormData(form);
          void run("new", "creating", async () => {
            try {
              if (remote)
                // The token is sealed to the server's key before it leaves the page; it is never in a request body.
                await sendSealed(
                  "computer.create:cua",
                  { secret: formText(f, "token") },
                  (sealed) =>
                    call("/api/computer/vms", "POST", {
                      name,
                      target: "cua",
                      endpoint: formText(f, "endpoint").trim(),
                      sealed,
                    }),
                );
              else if (draft.type === "local")
                await call("/api/computer/vms", "POST", {
                  name,
                  target: "local",
                  ...(localDrivers.length > 1
                    ? {
                        driver: localDrivers.includes(draft.driver)
                          ? draft.driver
                          : localDrivers[0],
                      }
                    : {}),
                });
              else
                await call("/api/computer/vms", "POST", {
                  name,
                  driver: draft.driver,
                  ...(creatable.length > 1 ? { os: draft.os } : {}),
                });
              setDraft({ ...draft, name: "" });
            } finally {
              // The token field is always cleared, success or not.
              form.reset();
            }
          });
        }}
      >
        <Input
          title={t("desktop.newComputer")}
          placeholder={t("desktop.namePlaceholder")}
          value={draft.name}
          maxLength={60}
          required={false}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
        />
        {(remoteOffered || hostOffered) && (
          <Select
            title={t("desktop.type")}
            required={false}
            value={draft.type}
            onChange={(e) => setDraft({ ...draft, type: e.target.value as "vm" | "cua" | "local" })}
            options={[
              ...(vmOffered ? [{ value: "vm", label: t("desktop.typeVm") }] : []),
              ...(hostOffered ? [{ value: "local", label: t("desktop.typeLocal") }] : []),
              ...(remoteOffered ? [{ value: "cua", label: t("desktop.typeRemote") }] : []),
            ]}
          />
        )}
        {draft.type === "local" && (
          <p className="text-xs text-muted-foreground">{t("desktop.localNote")}</p>
        )}
        {remote && (
          <>
            <Input
              title={t("desktop.address")}
              name="endpoint"
              required
              maxLength={300}
              // Not translated: a sample address.
              placeholder="https://mac.example.com:3211"
              inputMode="url"
              autoComplete="off"
              info={t("desktop.addressInfo")}
            />
            <Input
              title={t("desktop.token")}
              name="token"
              type="password"
              required
              minLength={8}
              maxLength={8000}
              autoComplete="new-password"
              spellCheck={false}
              info={t("desktop.tokenInfo")}
            />
          </>
        )}
        {!remote && creatable.length > 1 && (
          <Select
            title={t("desktop.system")}
            required={false}
            value={draft.os}
            onChange={(e) => setDraft({ ...draft, os: e.target.value as ComputerOsId })}
            options={creatable.map((o) => ({ value: o.id, label: o.label }))}
          />
        )}
        {/* A phone is driven with adb: there is no tool to pick. */}
        {!remote && draft.os !== "android" && driversFor(draft.type).length > 1 && (
          <Select
            title={t("desktop.driver")}
            required={false}
            value={
              driversFor(draft.type).includes(draft.driver)
                ? draft.driver
                : driversFor(draft.type)[0]
            }
            onChange={(e) => setDraft({ ...draft, driver: e.target.value as ComputerDriver })}
            options={driversFor(draft.type).map((d) => ({
              value: d,
              // Not translated: driver names.
              label: d === "cua" ? "Cua" : "agent-desktop",
            }))}
          />
        )}
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={busy?.id === "new" || !draft.name.trim()}
        >
          {busy?.id === "new" ? t("desktop.creating") : t("desktop.create")}
        </Button>
      </form>
      {systems.some((o) => !o.available) && (
        <ul className="space-y-0.5 text-xs text-muted-foreground">
          {systems
            .filter((o) => !o.available)
            .map((o) => (
              <li key={o.id}>
                <strong>{o.label}</strong>: {o.note}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
