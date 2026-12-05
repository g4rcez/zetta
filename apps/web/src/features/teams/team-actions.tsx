import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { Button, Input, Modal } from "@/components/ui";
import { useTranslation } from "@/i18n";

import { errorMessage } from "../chat/chat-client";
import { MentionTextarea } from "../chat/mention";
import { useSidebarData } from "../chat/sidebar-data";
import { Panel } from "../shared/ui";
import { teamsApi, type Team } from "./teams-api";

type Pending = "room" | "chat" | undefined;

/**
 * Opens a room or the team's chat. It sits outside the settings form, so Enter in the room title starts a room and does not save the team.
 * `unsaved` blocks it: the server starts the room with the team it holds, not with the edits on screen.
 */
export function TeamRoomPanel({ team, unsaved }: { team: Team; unsaved: boolean }) {
  const { t } = useTranslation(["teams"]);
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [firstMessage, setFirstMessage] = useState("");
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState<string>();
  const ready = team.members.length >= 2 && !unsaved;

  async function run(kind: Exclude<Pending, undefined>, go: () => Promise<unknown>) {
    setError(undefined);
    setPending(kind);
    try {
      await go();
    } catch (e) {
      setError(errorMessage(e));
      setPending(undefined);
    }
  }
  const startRoom = (event: FormEvent) => {
    event.preventDefault();
    const text = firstMessage.trim();
    void run("room", async () => {
      const id = await teamsApi.startRoom(team.id, {
        title: title.trim(),
        // The text is the goal and the first order, as in the New room page.
        ...(text ? { goal: text, firstMessage: text } : {}),
      });
      await navigate({ to: "/rooms", search: { id, view: "canvas" } });
    });
  };
  const openChat = () =>
    void run("chat", async () => {
      const id = await teamsApi.chat(team.id);
      await navigate({ to: "/rooms", search: { id } });
    });

  return (
    <Panel title={t("room.title")} description={t("room.description")}>
      <form onSubmit={startRoom} className="space-y-4">
        <Input
          title={t("room.roomTitle")}
          reportStatus={false}
          required={false}
          maxLength={120}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <MentionTextarea
          title={t("room.firstMessage")}
          reportStatus={false}
          required={false}
          rows={4}
          maxLength={1000}
          value={firstMessage}
          onChange={setFirstMessage}
        />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={!ready || pending !== undefined || !title.trim()}>
            {t("room.start")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!ready || pending !== undefined}
            onClick={openChat}
          >
            {t("room.chat")}
          </Button>
          {team.members.length < 2 && (
            <p className="text-sm text-muted-foreground">{t("room.needsBots")}</p>
          )}
          {team.members.length >= 2 && unsaved && (
            <p className="text-sm text-muted-foreground">{t("room.saveFirst")}</p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </Panel>
  );
}

/** Archives the team after a confirmation. Rooms already opened stay. */
export function DeleteTeamPanel({ team }: { team: Team }) {
  const { t } = useTranslation(["teams"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { reloadTeams } = useSidebarData();
  const [error, setError] = useState<string>();
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    const confirmed = await Modal.confirm<boolean>({
      title: t("delete.question", { name: team.name }),
      description: t("delete.description"),
      confirm: { text: t("delete.title"), theme: "danger" },
    });
    if (!confirmed) return;
    setError(undefined);
    setDeleting(true);
    try {
      await teamsApi.archive(team.id);
      void qc.invalidateQueries({ queryKey: ["teams"] });
      void reloadTeams();
      await navigate({ to: "/teams" });
    } catch (e) {
      setError(errorMessage(e));
      setDeleting(false);
    }
  }

  return (
    <Panel title={t("delete.title")} description={t("delete.description")}>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="text-destructive"
          disabled={deleting}
          onClick={() => void remove()}
        >
          {t("delete.title")}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </Panel>
  );
}
