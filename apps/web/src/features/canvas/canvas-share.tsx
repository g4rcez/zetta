import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CANVAS_SHARE_ROLES,
  CANVAS_VISIBILITIES,
  type CanvasShareRole,
  type CanvasVisibility,
} from "@zetta/core/canvas";
import { useState } from "react";

import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { PeoplePicker } from "../bot-sharing/people-picker";
import { errorMessage } from "../chat/chat-client";
import { Choice, Loading, Modal } from "../shared/ui";
import { canvasApi, canvasQueries, type CanvasSharing } from "./canvas-api";

const VISIBILITY_KEY = {
  private: { title: "share.private", hint: "share.privateHint" },
  people: { title: "share.people", hint: "share.peopleHint" },
  team: { title: "share.team", hint: "share.teamHint" },
} as const satisfies Record<CanvasVisibility, { title: string; hint: string }>;
const ROLE_KEY = { view: "share.role.view", edit: "share.role.edit" } as const satisfies Record<
  CanvasShareRole,
  string
>;

/** What a person may do on the board, as a choice: look, or look and change. */
function RoleSelect({
  value,
  onChange,
  label,
}: {
  value: CanvasShareRole;
  onChange: (role: CanvasShareRole) => void;
  label: string;
}) {
  const { t } = useTranslation(["canvas"]);
  return (
    <Select
      title={label}
      required={false}
      container="w-32 shrink-0"
      value={value}
      options={CANVAS_SHARE_ROLES.map((role) => ({ value: role, label: t(ROLE_KEY[role]) }))}
      onChange={(e) => onChange(e.target.value as CanvasShareRole)}
    />
  );
}

function ShareForm({
  canvasId,
  sharing,
  onDone,
}: {
  canvasId: string;
  sharing: CanvasSharing;
  onDone: () => void;
}) {
  const { t } = useTranslation(["canvas", "common"]);
  const queryClient = useQueryClient();
  const [visibility, setVisibility] = useState<CanvasVisibility>(sharing.visibility);
  const [teamRole, setTeamRole] = useState<CanvasShareRole>(sharing.teamRole);
  const [roles, setRoles] = useState<Record<string, CanvasShareRole>>(() =>
    Object.fromEntries(sharing.people.items.map((p) => [p.userId, p.role])),
  );
  const ids = Object.keys(roles);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const people = visibility === "people";
  async function save() {
    setError(undefined);
    setSaving(true);
    try {
      await canvasApi.setSharing(canvasId, {
        expectedVersion: sharing.version,
        visibility,
        teamRole,
        ...(people
          ? { people: ids.map((userId) => ({ userId, role: roles[userId] ?? "view" })) }
          : {}),
      });
      await queryClient.invalidateQueries({ queryKey: ["canvases"] });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="w-[min(92vw,640px)] space-y-4">
      <div role="radiogroup" aria-label={t("share.label")} className="grid gap-3 sm:grid-cols-3">
        {CANVAS_VISIBILITIES.map((choice) => (
          <Choice
            key={choice}
            name="canvas-visibility"
            value={choice}
            checked={visibility === choice}
            onSelect={() => setVisibility(choice)}
            title={t(VISIBILITY_KEY[choice].title)}
          >
            {t(VISIBILITY_KEY[choice].hint)}
          </Choice>
        ))}
      </div>
      {visibility === "team" ? (
        <RoleSelect value={teamRole} onChange={setTeamRole} label={t("share.teamCan")} />
      ) : null}
      {people ? (
        <PeoplePicker
          chosen={ids}
          saved={sharing.people.items}
          hideYou
          onChange={(next) =>
            setRoles((was) => Object.fromEntries(next.map((id) => [id, was[id] ?? "view"])))
          }
          trailing={(userId) => (
            <RoleSelect
              value={roles[userId] ?? "view"}
              label={t("share.personCan")}
              onChange={(role) => setRoles((was) => ({ ...was, [userId]: role }))}
            />
          )}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
        {error ? (
          <p role="alert" className="mr-auto text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <Button type="button" variant="outline" onClick={onDone} disabled={saving}>
          {t("common:cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => void save()}
          disabled={saving || (people && ids.length === 0)}
        >
          {t("share.save")}
        </Button>
      </div>
    </div>
  );
}

/** Who may open a canvas, and what each may do. Only the owner (or an administrator, for a canvas that is not private) changes it. */
export function CanvasShare({ canvasId, onClose }: { canvasId: string; onClose: () => void }) {
  const { t } = useTranslation(["canvas"]);
  const sharing = useQuery({ ...canvasQueries.sharing(canvasId), gcTime: 0 });
  return (
    <Modal title={t("share.title")} onClose={onClose}>
      {sharing.isPending ? (
        <Loading />
      ) : sharing.isError ? (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage(sharing.error)}
        </p>
      ) : (
        <ShareForm canvasId={canvasId} sharing={sharing.data} onDone={onClose} />
      )}
    </Modal>
  );
}
