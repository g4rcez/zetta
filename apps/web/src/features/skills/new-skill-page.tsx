import { LightningIcon } from "@phosphor-icons/react";
import { Alert } from "@g4rcez/components/alert";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { errorMessage } from "../chat/chat-client";
import { SkillForm } from "./skill-form";
import { skillsApi } from "./skills-api";
import { unzipSkill, ZipError } from "./skill-zip";

const toBase64 = (bytes: Uint8Array) => {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};

/** Creates a skill from a zip of its folder (SKILL.md and the files next to it). */
async function importZip(file: File, needsDescription: string) {
  const folder = file.name.replace(/\.zip$/i, "");
  const parsed = unzipSkill(new Uint8Array(await file.arrayBuffer()), folder);
  if (!parsed.description) throw new Error(needsDescription);
  const made = await skillsApi.create({
    name: parsed.name,
    description: parsed.description,
    body: parsed.body,
  });
  for (let i = 0; i < parsed.files.length; i += 50)
    await skillsApi.putFiles(
      made.id,
      parsed.files.slice(i, i + 50).map((f) => ({
        path: f.path,
        mode: f.mode,
        encoding: "base64" as const,
        content: toBase64(f.content),
      })),
    );
}

/** Where a skill is written, or filled from a SKILL.md file or a zip of its folder. Saving goes back to the list, where it is attached to bots. */
export function NewSkillPage({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation(["skills"]);
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const finish = async (work: () => Promise<unknown>, done: string) => {
    setError(undefined);
    try {
      await work();
    } catch (e) {
      setError(errorMessage(e));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["skills", "list"] });
    toast.success(done);
    onBack();
  };
  return (
    <PageFrame width="form">
      <PageHeader icon={LightningIcon} title={t("new.title")} lede={t("new.description")} />
      {error && <Alert theme="danger">{error}</Alert>}
      <label className="inline-block cursor-pointer text-sm underline underline-offset-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
        {t("new.importZip")}
        <input
          type="file"
          accept=".zip,application/zip"
          className="sr-only"
          onChange={(e) => {
            const input = e.currentTarget;
            const picked = input.files?.[0];
            if (!picked) return;
            void finish(async () => {
              try {
                await importZip(picked, t("new.needsDescription"));
              } catch (err) {
                throw err instanceof ZipError ? new Error(err.message) : err;
              } finally {
                input.value = "";
              }
            }, t("new.imported"));
          }}
        />
      </label>
      <SkillForm
        submitLabel={t("new.save")}
        onSubmit={(draft) => finish(() => skillsApi.create(draft), t("new.saved"))}
        onCancel={onBack}
      />
    </PageFrame>
  );
}
