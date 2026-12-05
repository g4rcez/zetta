import { KeyIcon, TerminalWindowIcon } from "@phosphor-icons/react";

import { useTranslation } from "@/i18n";
import { linkParts } from "../chat/setup-card-data";
import { ChoiceBoxes } from "./choice-boxes";

export type GithubMethod = "cli" | "token";

// The bot reads the server's own guide (plugins/catalog.ts); these are the same steps, split by method for the person.
const STEP_KEYS = {
  cli: ["plugins:github.cliRun", "plugins:github.cliChoose", "plugins:github.cliCheck"],
  token: [
    "plugins:github.tokenOpen",
    "plugins:github.tokenPick",
    "plugins:github.tokenGrant",
    "plugins:github.tokenPaste",
  ],
} as const satisfies Record<GithubMethod, readonly string[]>;

/** How GitHub is connected: the CLI login already on the server (no token to keep) or a personal access token. */
export function GithubAuth({
  method,
  onChange,
}: {
  method: GithubMethod;
  onChange: (m: GithubMethod) => void;
}) {
  const { t } = useTranslation(["plugins"]);
  return (
    <div className="space-y-2">
      <ChoiceBoxes
        label={t("github.method")}
        value={method}
        onChange={onChange}
        options={[
          {
            value: "cli",
            // Not translated: the name of GitHub's tool.
            label: "GitHub CLI",
            badge: t("github.recommended"),
            icon: TerminalWindowIcon,
            hint: t("github.cliHint"),
          },
          {
            value: "token",
            label: t("github.token"),
            icon: KeyIcon,
            hint: t("github.tokenHint"),
          },
        ]}
      />
      <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
        {STEP_KEYS[method].map((s) => (
          <li key={s}>
            {linkParts(t(s)).map((p, i) =>
              p.href ? (
                <a
                  key={i}
                  href={p.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all underline"
                >
                  {p.text}
                </a>
              ) : (
                <span key={i}>{p.text}</span>
              ),
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
