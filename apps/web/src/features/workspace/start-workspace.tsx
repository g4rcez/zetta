import { useState, type FormEvent } from "react";
import { WORKSPACE_NAME_MAX } from "@zetta/core/workspace";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";

import { errorMessage } from "../chat/chat-client";
import { formText } from "../shared/form-data";
import { Panel } from "../shared/ui";
import { workspaceApi, type StartedWorkspace } from "./workspace-api";

/** The address name from a workspace's name: lowercase letters, digits and dashes. */
export const slugOf = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);

type StartedProps = { started: StartedWorkspace; onDone: () => void };
/** The owner's invitation code, shown once. */
function Started({ started, onDone }: StartedProps) {
  const { t } = useTranslation(["workspace"]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(started.invitation.token);
      toast.success(t("start.codeCopied"));
    } catch {
      toast.error(t("start.copyByHand"));
    }
  };
  return (
    <div className="space-y-3 text-sm" aria-live="polite">
      <p className="text-pretty">{t("start.ready", { name: started.workspace.name })}</p>
      <Input
        title={t("start.ownerCode")}
        id="started-workspace-token"
        autoComplete="off"
        spellCheck={false}
        readOnly
        value={started.invitation.token}
        onFocus={(event) => event.target.select()}
      />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void copy()}>
          {t("start.copyCode")}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t("start.done")}
        </Button>
      </div>
    </div>
  );
}

/**
 * Root starts a workspace for another organization: its name, its address name and the e-mail of the person who will own it. Root has
 * no seat in it: its owner invites their own people, and what is inside is theirs.
 */
export function StartWorkspace() {
  const { t } = useTranslation(["workspace"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [started, setStarted] = useState<StartedWorkspace>();
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError(undefined);
    try {
      setStarted(
        await workspaceApi.start({
          name: formText(data, "name").trim(),
          slug: formText(data, "slug").trim(),
          ownerEmail: formText(data, "ownerEmail").trim(),
        }),
      );
      form.reset();
      setSlug("");
      setSlugTouched(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="start-workspace" aria-label={t("start.title")}>
      <Panel title={t("start.title")} description={t("start.description")}>
        {started ? (
          <Started started={started} onDone={() => setStarted(undefined)} />
        ) : (
          <form onSubmit={(e) => void submit(e)} className="grid gap-3 text-sm sm:max-w-md">
            <Input
              name="name"
              title={t("start.name")}
              required
              maxLength={WORKSPACE_NAME_MAX}
              onChange={(e) => !slugTouched && setSlug(slugOf(e.currentTarget.value))}
            />
            <Input
              name="slug"
              title={t("start.slug")}
              required
              value={slug}
              pattern="[a-z0-9][a-z0-9-]{1,62}"
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.currentTarget.value);
              }}
            />
            <Input name="ownerEmail" type="email" title={t("start.ownerEmail")} required />
            {error && (
              <p role="alert" className="text-pretty text-destructive">
                {error}
              </p>
            )}
            <div>
              <Button type="submit" disabled={busy}>
                {busy ? t("start.starting") : t("start.submit")}
              </Button>
            </div>
          </form>
        )}
      </Panel>
    </section>
  );
}
