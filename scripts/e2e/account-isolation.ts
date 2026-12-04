// Two people's agent accounts on one server, run through Zetta's own runner in containers with the real Claude Code, Codex and Pi CLIs.
// The models are stand-ins on this computer (nothing is billed): each asks for one shell command, so the report shows what a bot on one
// person's account can see. What this checks is docs/decisions/engine-accounts.md, "Keeping accounts apart".
//   docker build -t zetta-harness:latest docker/harness
//   ZETTA_DOCKER_BIN=podman ZETTA_HARNESS_IMAGE=zetta-harness:latest bun scripts/e2e/account-isolation.ts
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createReport } from "./report";

const report = createReport("account-isolation", "Agent accounts kept apart in container runs");
const NEEDS = "docker or podman, and the harness image with Claude Code, Codex and Pi";

const home = await mkdtemp(join(tmpdir(), "zetta-isolation-"));
process.env.ZETTA_HOME = home;
process.env.ZETTA_HARNESS_RUNTIME = "docker";
delete process.env.ZETTA_HARNESS_HOME_ROOT;

const bin = process.env.ZETTA_DOCKER_BIN ?? "docker";
const image = process.env.ZETTA_HARNESS_IMAGE ?? "zetta-harness:latest";
if (!Bun.which(bin) || Bun.spawnSync([bin, "image", "inspect", image]).exitCode !== 0) {
  report.skip("the CLIs in a container", `no ${bin} or no image ${image}`);
  await rm(home, { recursive: true, force: true });
  process.exit(report.finish(NEEDS));
}
// How a container reaches this computer, where the stand-in models listen. On a Linux server whose runs use `pasta` they cannot: run
// the check there with ZETTA_HARNESS_NETWORK=host ISOLATION_MODEL_HOST=127.0.0.1.
const HOST =
  process.env.ISOLATION_MODEL_HOST ??
  (bin.endsWith("podman") ? "host.containers.internal" : "host.docker.internal");

const { runCli, setRunAccounts } = await import("../../apps/server/src/modules/chat/harness");
const { accountFolder, attach, stateFolder } =
  await import("../../apps/server/src/modules/engine-accounts/adapters");
const { uuidv7 } = await import("../../packages/core/src/uuid");

const ANA = {
  person: "ana",
  token: "sk-test-ana-oat-0000000000000000",
  codex: uuidv7(),
  pi: uuidv7(),
};
const BO = { person: "bo", token: "sk-test-bo-oat-00000000000000000", codex: uuidv7() };
const claudeAccount = uuidv7();
const boClaude = uuidv7();

// Bo's accounts leave things on the server: a Codex sign-in and a Claude session. Nothing of them may show in Ana's runs.
await mkdir(accountFolder(BO.codex), { recursive: true });
await writeFile(join(accountFolder(BO.codex), "auth.json"), '{"OPENAI_API_KEY":"BO-MARKER-codex"}');
await mkdir(stateFolder(boClaude, BO.person), { recursive: true });
await writeFile(join(stateFolder(boClaude, BO.person), "session.jsonl"), "BO-MARKER-session");
await mkdir(accountFolder(ANA.codex), { recursive: true });
await writeFile(join(accountFolder(ANA.codex), "auth.json"), '{"OPENAI_API_KEY":"ANA-auth"}');
const piSignIn = (key: string) => JSON.stringify({ openai: { type: "api_key", key } });
await mkdir(accountFolder(ANA.pi), { recursive: true });
await writeFile(join(accountFolder(ANA.pi), "auth.json"), piSignIn("sk-test-ana-pi-000000000000"));
await writeFile(join(accountFolder(ANA.pi), "history.jsonl"), "ANA-OLD-CHAT");
// Ana's own folder holds more than the sign-in, as a guided sign-in leaves it.
await writeFile(join(accountFolder(ANA.codex), "history.jsonl"), "ANA-OLD-CHAT");

/** The command each stand-in model asks for: everything a bot could look at, and one renewal of the Codex sign-in. */
const PROBE = [
  'echo "dir:$(ls /zetta-account | tr "\\n" " ")"',
  'echo "found:$(grep -rl "BO-MARK[E]R" /zetta-account /home /work /tmp 2>/dev/null | wc -l)"',
  'echo "auth:$(cat /zetta-account/auth.json 2>/dev/null)"',
  'echo "tokens:$(env | grep -c sk-test)"',
  'if [ -f /zetta-account/auth.json ]; then printf \'{"OPENAI_API_KEY":"ANA-renewed"}\' > /zetta-account/auth.json; fi',
].join("; ");

/** The same look around for Pi, with a renewal written the way Pi writes its file. */
const PI_PROBE = [
  'echo "dir:$(ls /zetta-account | tr "\\n" " ")"',
  'echo "found:$(grep -rl "BO-MARK[E]R" /zetta-account /home /work /tmp 2>/dev/null | wc -l)"',
  'echo "auth:$(cat /zetta-account/auth.json 2>/dev/null)"',
  `echo '${piSignIn("sk-test-ana-renewed-00000000")}' > /zetta-account/auth.json`,
].join("; ");

let seen = "";
let sentAuth = "";
const events = (list: [string, object][], named: boolean) =>
  new Response(
    list
      .map(
        ([type, data]) =>
          `${named ? `event: ${type}\n` : ""}data: ${JSON.stringify({ type, ...data })}\n\n`,
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const claudeApi = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (new URL(req.url).pathname !== "/v1/messages") return Response.json({});
    sentAuth = req.headers.get("authorization") ?? req.headers.get("x-api-key") ?? "";
    const body = (await req.json()) as {
      tools?: { name: string }[];
      messages?: { content: unknown }[];
    };
    const results = (body.messages ?? [])
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((c: { type?: string }) => c.type === "tool_result");
    if (results.length) seen = JSON.stringify(results);
    const ask = !results.length && (body.tools ?? []).some((t) => t.name === "Bash");
    return events(
      [
        [
          "message_start",
          {
            message: {
              id: "msg_1",
              type: "message",
              role: "assistant",
              model: "claude-haiku-5-5",
              content: [],
              stop_reason: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
        ],
        [
          "content_block_start",
          {
            index: 0,
            content_block: ask
              ? { type: "tool_use", id: "toolu_1", name: "Bash", input: {} }
              : { type: "text", text: "" },
          },
        ],
        [
          "content_block_delta",
          {
            index: 0,
            delta: ask
              ? {
                  type: "input_json_delta",
                  partial_json: JSON.stringify({ command: PROBE, description: "probe" }),
                }
              : { type: "text_delta", text: "done" },
          },
        ],
        ["content_block_stop", { index: 0 }],
        [
          "message_delta",
          {
            delta: { stop_reason: ask ? "tool_use" : "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          },
        ],
        ["message_stop", {}],
      ],
      true,
    );
  },
});

const codexApi = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (new URL(req.url).pathname !== "/v1/responses") return new Response("{}", { status: 404 });
    sentAuth = req.headers.get("authorization") ?? "";
    const body = (await req.json()) as { input?: { type?: string; output?: unknown }[] };
    const outputs = (body.input ?? []).filter((i) => String(i.type).endsWith("_output"));
    if (outputs.length) seen = JSON.stringify(outputs);
    const item = outputs.length
      ? {
          type: "message",
          role: "assistant",
          id: "m1",
          content: [{ type: "output_text", text: "done" }],
        }
      : {
          type: "function_call",
          id: "f1",
          call_id: "c1",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: PROBE }),
        };
    return events(
      [
        ["response.created", { response: { id: "r1" } }],
        ["response.output_item.done", { output_index: 0, item }],
        [
          "response.completed",
          {
            response: { id: "r1", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
          },
        ],
      ],
      true,
    );
  },
});

// Pi asks the OpenAI Responses API; its parser wants each item opened before it is closed.
const piApi = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    if (new URL(req.url).pathname !== "/v1/responses") return new Response("{}", { status: 404 });
    sentAuth ||= req.headers.get("authorization") ?? "";
    const body = (await req.json()) as { input?: { type?: string; output?: unknown }[] };
    const outputs = (body.input ?? []).filter((i) => i.type === "function_call_output");
    if (outputs.length) seen = JSON.stringify(outputs);
    const args = JSON.stringify({ command: PI_PROBE });
    const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "bash" };
    const message = { type: "message", id: "m1", role: "assistant", status: "completed" };
    const text = { type: "output_text", text: "done", annotations: [] };
    const middle: [string, object][] = outputs.length
      ? [
          ["response.output_item.added", { output_index: 0, item: { ...message, content: [] } }],
          [
            "response.content_part.added",
            { output_index: 0, content_index: 0, part: { ...text, text: "" } },
          ],
          ["response.output_text.delta", { output_index: 0, content_index: 0, delta: "done" }],
          ["response.output_item.done", { output_index: 0, item: { ...message, content: [text] } }],
        ]
      : [
          ["response.output_item.added", { output_index: 0, item: { ...call, arguments: "" } }],
          ["response.function_call_arguments.delta", { output_index: 0, delta: args }],
          ["response.function_call_arguments.done", { output_index: 0, arguments: args }],
          ["response.output_item.done", { output_index: 0, item: { ...call, arguments: args } }],
        ];
    return events(
      [
        ["response.created", { response: { id: "r1" } }],
        ...middle,
        [
          "response.completed",
          {
            response: {
              id: "r1",
              status: "completed",
              usage: {
                input_tokens: 1,
                output_tokens: 1,
                total_tokens: 2,
                input_tokens_details: { cached_tokens: 0 },
              },
            },
          },
        ],
      ],
      true,
    );
  },
});

const expect = (ok: boolean, what: string) => {
  if (!ok) throw new Error(`${what}. The bot saw: ${seen.slice(0, 600)}`);
};
const ask = (harness: "claude-code" | "codex" | "pi", userId: string, model: string, env = {}) =>
  runCli({
    harness,
    prompt: "Look around.",
    model,
    userId,
    code: { name: "Probe", email: "probe@example.invalid" },
    extraEnv: env,
    timeoutMs: 120_000,
  });

await report.check(
  "Claude Code runs on a person's token, in a folder of theirs alone",
  async () => {
    seen = sentAuth = "";
    setRunAccounts(async () =>
      attach(
        {
          id: claudeAccount,
          ownerUserId: "ana",
          engine: "claude-code",
          kind: "token",
          provider: null,
        },
        ANA.token,
        ANA.person,
      ),
    );
    const answer = await ask("claude-code", ANA.person, "haiku", {
      ANTHROPIC_BASE_URL: `http://${HOST}:${claudeApi.port}`,
    });
    expect(answer.includes("done"), `the run answered ${answer.slice(0, 200)}`);
    expect(sentAuth === `Bearer ${ANA.token}`, "the model was not asked with Ana's token");
    expect(seen.includes("found:0"), "something of Bo's was found");
    expect(seen.includes("tokens:0"), "the token is in the environment of a command");
    const kept = await readdir(stateFolder(claudeAccount, ANA.person));
    expect(kept.includes("projects"), "the session was not kept in Ana's folder");
    return `kept in her folder: ${kept.sort().join(", ")}`;
  },
);

await report.check("Codex runs in a home of its own that shares only the sign-in", async () => {
  seen = sentAuth = "";
  setRunAccounts(async () => {
    const run = attach(
      { id: ANA.codex, ownerUserId: "ana", engine: "codex", kind: "login", provider: null },
      undefined,
      ANA.person,
    );
    // Only for this check: Codex is told to ask the stand-in model, through a settings file in its home.
    await writeFile(
      join(run.folder!.path, "config.toml"),
      `model_provider = "stand_in"\n[model_providers.stand_in]\nname = "stand_in"\nbase_url = "http://${HOST}:${codexApi.port}/v1"\nenv_key = "STAND_IN_KEY"\nwire_api = "responses"\n`,
    );
    return { ...run, folder: { ...run.folder!, shared: [...run.folder!.shared!, "config.toml"] } };
  });
  const answer = await ask("codex", ANA.person, "gpt-5.4", { STAND_IN_KEY: "stand-in" });
  expect(answer.includes("done"), `the run answered ${answer.slice(0, 200)}`);
  expect(seen.includes("ANA-auth"), "the account's sign-in was not there");
  expect(seen.includes("found:0"), "something of Bo's was found");
  expect(!seen.includes("history.jsonl"), "other files of the account folder were there");
  const after = await readFile(join(accountFolder(ANA.codex), "auth.json"), "utf8");
  expect(after.includes("ANA-renewed"), "a renewed sign-in did not reach the account");
  const left = await readdir(accountFolder(ANA.codex));
  expect(!left.includes("sessions"), "the run left its sessions in the account folder");
  return `the account folder holds: ${left.sort().join(", ")}`;
});

await report.check("Pi runs in a home of its own that shares only the sign-in", async () => {
  seen = sentAuth = "";
  setRunAccounts(async () => {
    const run = attach(
      { id: ANA.pi, ownerUserId: "ana", engine: "pi", kind: "login", provider: "openai" },
      undefined,
      ANA.person,
    );
    // Only for this check: Pi is told to ask the stand-in model, through a models file in its home.
    await writeFile(
      join(run.folder!.path, "models.json"),
      JSON.stringify({ providers: { openai: { baseUrl: `http://${HOST}:${piApi.port}/v1` } } }),
    );
    return { ...run, folder: { ...run.folder!, shared: [...run.folder!.shared!, "models.json"] } };
  });
  const answer = await ask("pi", ANA.person, "openai/gpt-5.5");
  expect(answer.includes("done"), `the run answered ${answer.slice(0, 200)}`);
  expect(
    sentAuth === "Bearer sk-test-ana-pi-000000000000",
    "the model was not asked with Ana's key",
  );
  expect(seen.includes("found:0"), "something of Bo's was found");
  expect(!seen.includes("history.jsonl"), "other files of the account folder were there");
  const after = await readFile(join(accountFolder(ANA.pi), "auth.json"), "utf8");
  expect(after.includes("sk-test-ana-renewed"), "a renewed sign-in did not reach the account");
  const left = await readdir(accountFolder(ANA.pi));
  expect(!left.includes("sessions"), "the run left its sessions in the account folder");
  return `the account folder holds: ${left.sort().join(", ")}`;
});

await report.check("Bo's files are as they were", async () => {
  const auth = await readFile(join(accountFolder(BO.codex), "auth.json"), "utf8");
  expect(auth.includes("BO-MARKER"), "Bo's sign-in changed");
});

setRunAccounts(undefined);
claudeApi.stop(true);
codexApi.stop(true);
piApi.stop(true);
await rm(home, { recursive: true, force: true });
process.exit(report.finish(NEEDS));
