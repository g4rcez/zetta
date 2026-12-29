import { Alert } from "@g4rcez/components/alert";
import { ArrowLeftIcon, SparkleIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState, type FormEvent } from "react";

import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { errorMessage } from "../chat/chat-client";
import { useBots } from "../chat/use-bots";
import { MentionTextarea } from "../chat/mention";
import { MemberPicker } from "./member-picker";
import { BRIEF_FIELDS, BRIEF_MAX, EMPTY_BRIEF, projectsApi, type Brief } from "./projects-api";

/**
 * A project in under a minute: its name, one sentence about what is wanted, and who works on it. The sentence can be turned into the four
 * answers of the brief by the person's chief bot; they are a draft to correct, and every one of them may stay empty.
 */
export function NewProjectPage() {
  const { t } = useTranslation(["projects", "common"]);
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The first page of bots; the text boxes find the others on the server.
  const { bots: botList } = useBots();
  const [name, setName] = useState("");
  const [sentence, setSentence] = useState("");
  const [brief, setBrief] = useState<Brief>(EMPTY_BRIEF);
  const [bots, setBots] = useState<string[]>([]);
  const [people, setPeople] = useState<string[]>([]);
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function draft() {
    if (!name.trim() || !sentence.trim()) return setNote(t("new.needNameAndSentence"));
    setDrafting(true);
    setNote(undefined);
    try {
      const r = await projectsApi.draft(name.trim(), sentence.trim());
      if (r.kind === "ok") setBrief(r.value);
      else setNote(t("new.draftFailed", { reason: r.reason }));
    } catch (x) {
      setNote(t("new.draftFailed", { reason: errorMessage(x) }));
    } finally {
      setDrafting(false);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!name.trim()) return setError(t("new.needName"));
    setBusy(true);
    setError(undefined);
    try {
      // With no answer written, the sentence itself is the outcome: nothing the person typed is lost.
      const answers = brief.outcome.trim() ? brief : { ...brief, outcome: sentence.trim() };
      const made = await projectsApi.create({ name: name.trim(), ...answers, bots, people });
      await qc.invalidateQueries({ queryKey: ["projects"] });
      await navigate({ to: "/projects/$projectId", params: { projectId: made.id } });
    } catch (x) {
      setError(errorMessage(x));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="h-full overflow-y-auto">
      <form
        aria-label={t("new.title")}
        onSubmit={(e) => void submit(e)}
        className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-8"
      >
        <Link
          to="/projects"
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden="true" className="size-4" />
          {t("title")}
        </Link>
        <header>
          <h1 className="text-2xl text-balance">{t("new.title")}</h1>
          <p className="text-sm text-pretty text-muted-foreground">{t("new.intro")}</p>
        </header>
        <Input
          title={t("name")}
          placeholder={t("new.nameExample")}
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="space-y-2">
          <MentionTextarea
            title={t("new.sentence")}
            bots={botList}
            rows={2}
            maxLength={BRIEF_MAX}
            placeholder={t("new.sentenceExample")}
            value={sentence}
            onChange={setSentence}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={drafting}
              onClick={() => void draft()}
            >
              <SparkleIcon aria-hidden="true" className="size-4" />
              {drafting ? t("new.drafting") : t("new.draft")}
            </Button>
            <p
              role="status"
              className="min-w-0 flex-1 basis-60 text-sm text-pretty text-muted-foreground"
            >
              {note ?? t("new.draftNote")}
            </p>
          </div>
        </div>
        <fieldset className="space-y-4">
          <legend className="mb-2 text-sm font-medium">{t("new.briefLegend")}</legend>
          {BRIEF_FIELDS.map((f) => (
            <MentionTextarea
              key={f.key}
              title={t(f.questionKey)}
              bots={botList}
              rows={2}
              maxLength={BRIEF_MAX}
              placeholder={t(f.placeholderKey)}
              value={brief[f.key]}
              onChange={(text) => setBrief((b) => ({ ...b, [f.key]: text }))}
            />
          ))}
        </fieldset>
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-medium">{t("whoWorksOnIt")}</h2>
            <p className="text-sm text-pretty text-muted-foreground">{t("new.membersHint")}</p>
          </div>
          <MemberPicker bots={bots} people={people} onBots={setBots} onPeople={setPeople} />
        </section>
        {error && <Alert theme="danger">{error}</Alert>}
        <div className="flex justify-end gap-2 border-t pt-4">
          <Button type="button" variant="ghost" onClick={() => void navigate({ to: "/projects" })}>
            {t("common:cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? t("new.creating") : t("new.create")}
          </Button>
        </div>
      </form>
    </div>
  );
}
