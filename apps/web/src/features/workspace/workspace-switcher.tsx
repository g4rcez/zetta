import { Alert } from "@g4rcez/components/alert";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { CaretUpDownIcon, PlusIcon, SignInIcon } from "@phosphor-icons/react";
import { useState, type FormEvent } from "react";

import { LoadMore } from "@/components/load-more";
import { Button, Input, Menu, MenuGroup, MenuItem, MenuSeparator, Modal } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { workspaceApi, workspaceQueries } from "./workspace-api";

type JoinProps = { open: boolean; onClose: () => void; onJoined: (slug: string) => void };
/**
 * Another workspace's invitation, for a person who is already here: the code its administrator gave them. Someone new signs up with the
 * same code instead.
 */
function JoinWorkspace({ open, onClose, onJoined }: JoinProps) {
  const { t } = useTranslation(["workspace", "common"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A pasted code often brings the spaces around it.
    const token = formText(new FormData(event.currentTarget), "token").trim();
    if (!token) return setError(t("switcher.pasteCode"));
    setBusy(true);
    setError(undefined);
    try {
      const joined = await workspaceApi.join(token);
      toast.success(t("switcher.joined", { name: joined.name }));
      onJoined(joined.slug);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onChange={(next: boolean) => !next && onClose()}
      title={t("switcher.join")}
      ariaDescription={t("switcher.joinDescription")}
      overlayClickClose
    >
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 text-sm">
        <p className="text-pretty text-muted-foreground">{t("switcher.joinHelp")}</p>
        <Input name="token" title={t("switcher.code")} autoComplete="off" spellCheck={false} />
        {error && <Alert theme="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? t("switcher.joining") : t("switcher.submit")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The workspace this tab works in, and the others the person is in. Choosing one opens its overview: what the page showed belongs to the
 * workspace before. The choice lives in the address (lib/workspace-scope.ts), so each tab keeps its own.
 */
export function WorkspaceSwitcher({ collapsed }: { collapsed: boolean }) {
  const { t } = useTranslation(["workspace"]);
  const all = useInfiniteQuery(workspaceQueries.all());
  const workspaces = flatItems(all.data);
  const navigate = useNavigate();
  const [joining, setJoining] = useState(false);
  if (!workspaces.length) return null;
  // The server lists the one this tab works in first, so it is on the first page.
  const current = workspaces.find((w) => w.current) ?? workspaces[0]!;
  const open = (slug: string) => void navigate({ to: "/dashboard", search: { w: slug } as never });
  const trigger = collapsed ? (
    <span
      aria-hidden="true"
      className="flex size-8 items-center justify-center rounded-md bg-muted text-xs font-semibold"
    >
      {current.name.slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <span className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-sm">
      <span className="truncate font-medium">{current.name}</span>
      <CaretUpDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
    </span>
  );
  return (
    <>
      <Menu
        hover={false}
        title={t("switcher.current", { name: current.name })}
        floatingClassName="w-64 max-w-[calc(100vw-1rem)]"
        label={trigger}
      >
        <MenuGroup label={t("switcher.list")}>
          {workspaces.map((w) => (
            <MenuItem
              key={w.id}
              title={w.name}
              role="menuitemradio"
              checked={w.id === current.id}
              onClick={() => w.id !== current.id && open(w.slug)}
            >
              <span className="truncate">{w.name}</span>
            </MenuItem>
          ))}
          {all.hasNextPage && (
            <LoadMore
              hasMore
              loading={all.isFetchingNextPage}
              onMore={() => void all.fetchNextPage()}
            />
          )}
        </MenuGroup>
        <MenuSeparator />
        <MenuItem title={t("switcher.join")} onClick={() => setJoining(true)}>
          <SignInIcon aria-hidden="true" />
          {t("switcher.join")}
        </MenuItem>
        {all.data?.pages[0]?.mayCreate && (
          <MenuItem
            title={t("switcher.startFull")}
            onClick={() =>
              void navigate({
                to: "/studio/$tab",
                params: { tab: "invites" },
                hash: "start-workspace",
              })
            }
          >
            <PlusIcon aria-hidden="true" />
            {t("start.title")}
          </MenuItem>
        )}
      </Menu>
      {/*
        Mounted only while it is open. This sidebar also lives inside the phone drawer (a library Modal), and a Modal that sits closed
        inside another Modal keeps the outer one's exit from ever finishing: its full-screen overlay then stays at opacity 0 and takes
        every tap on the page behind it.
      */}
      {joining && (
        <JoinWorkspace
          open
          onClose={() => setJoining(false)}
          onJoined={(slug) => {
            setJoining(false);
            open(slug);
          }}
        />
      )}
    </>
  );
}
