import {
  orderText,
  type DeviceNotice,
  type MirroredApproval,
  type OwnerDecision,
} from "@zetta/core/device-owner";
import { topics } from "@zetta/core/live-topics";
import { tenant, type Database } from "@zetta/db";
import { closeAttentionKey, raiseAttention } from "../features/attention";
import { events } from "../events/bus";
import type { DeviceHub } from "./hub";

/** Who a connected computer belongs to: what the channel needs to put a card in front of the right person. */
export type DeviceRef = { id: string; ownerUserId: string; name: string; workspaceId: string };

/** What the channel does with the cards in the person's queue. Real ones write attention cards; tests record the calls. */
export type OwnerCards = {
  raise(ref: DeviceRef, approval: MirroredApproval): Promise<void>;
  close(ref: DeviceRef, approvalId: string, status: "resolved" | "cancelled"): Promise<void>;
};

/** At most this many waiting requests of one computer are shown: a computer that floods them is not a person at a desk. */
export const MAX_OPEN = 20;
/** A computer refuses a request by itself after two minutes; one that claims longer is not believed. */
export const MAX_LIFETIME_MS = 5 * 60_000;

/** The card of one request. Both ids have no colon (a UUID, and letters, digits and dashes), so the first colon splits them. */
export const approvalSubject = (deviceId: string, approvalId: string) =>
  `${deviceId}:${approvalId}`;
export function parseApprovalSubject(subject: string | null | undefined) {
  const at = subject?.indexOf(":") ?? -1;
  if (!subject || at < 1 || at === subject.length - 1) return null;
  return { deviceId: subject.slice(0, at), approvalId: subject.slice(at + 1) };
}
const keyOf = (deviceId: string, approvalId: string) => `device:${deviceId}:${approvalId}`;

const TITLE: Record<MirroredApproval["method"], (bot: string, device: string) => string> = {
  run: (bot, device) => `${bot} wants to run a command on ${device}`,
  list: (bot, device) => `${bot} wants to list a folder on ${device}`,
  connect: (bot, device) => `${bot} wants to reach a site through ${device}`,
};

/** The real cards: attention cards of the `device_approval` kind, in the workspace of the computer. */
export function attentionCards(db: Database): OwnerCards {
  return {
    raise: (ref, a) =>
      tenant.run(ref.workspaceId, async () => {
        await raiseAttention(db, ref.ownerUserId, {
          kind: "device_approval",
          source: "bot",
          title: TITLE[a.method](a.bot, ref.name),
          // The command, path or site in full: the person decides on exactly this.
          detail: a.detail,
          nextAction:
            "It is also waiting on the computer itself. Whichever you answer first counts.",
          subjectId: approvalSubject(ref.id, a.id),
          sourceKey: keyOf(ref.id, a.id),
        });
      }),
    close: (ref, approvalId, status) =>
      tenant.run(ref.workspaceId, () =>
        closeAttentionKey(db, ref.ownerUserId, keyOf(ref.id, approvalId), status),
      ),
  };
}

/** Where what a running command prints, and how it ended, goes (modules/terminal). */
export type RunSink = {
  output(deviceId: string, runId: string, chunk: string): void;
  end(deviceId: string, notice: Extract<DeviceNotice, { type: "run_end" }>): void;
};

/** Where what a bot's engine printed on a computer, and how it ended, goes (modules/devices/engine.ts). */
export type EngineSink = {
  out(deviceId: string, runId: string, stream: "out" | "err", data: string): void;
  end(deviceId: string, notice: Extract<DeviceNotice, { type: "engine_end" }>): void;
  /** The computer's connection ended: every engine it was running ended with it. */
  gone(deviceId: string): void;
};

type State = {
  ref: DeviceRef;
  ownerAccess: boolean;
  /** The computer can show its screen (said only with `ownerAccess`). */
  screen: boolean;
  /** The person let this computer run their bots when asked. */
  botRuns: boolean;
  approvals: Map<string, MirroredApproval>;
};

/**
 * What a connected computer shows of the requests waiting for its person, and what the person answers from another device
 * (packages/core/src/device-owner.ts). The computer is in charge: it says whether it takes answers at all (`capabilities`), and the
 * server never invents one. State lives in this process, like the connection it describes; it is cleared when the connection ends.
 */
export function createOwnerChannel(deps: {
  hub: Pick<DeviceHub, "send" | "onGone">;
  cards: OwnerCards;
  now?: () => number;
}) {
  const { hub, cards, now = Date.now } = deps;
  const states = new Map<string, State>();
  let runs: RunSink | undefined;
  let engines: EngineSink | undefined;
  const tell = (ref: DeviceRef) => events.publish([ref.ownerUserId], topics.devices);
  const quietly = (work: Promise<unknown>) => work.catch(() => {});

  const live = (a: MirroredApproval) => a.expiresAt > now();
  /** Whether a request still waits at the computer (so its card still needs the person). */
  const isOpen = (deviceId: string, approvalId: string): boolean => {
    const state = states.get(deviceId);
    const a = state?.approvals.get(approvalId);
    return !!state && state.ownerAccess && !!a && live(a);
  };
  /** Closes every card of a state (its computer went away, or stopped taking answers). */
  async function closeAll(state: State, status: "resolved" | "cancelled") {
    const open = [...state.approvals.keys()];
    state.approvals.clear();
    await Promise.all(open.map((id) => quietly(cards.close(state.ref, id, status))));
  }

  const channel = {
    /** Sets where what a bot's engine prints on a computer goes. */
    setEngines(sink: EngineSink) {
      engines = sink;
    },
    /** Sets where the output of the commands the person started on a computer goes. */
    setRuns(sink: RunSink) {
      runs = sink;
    },
    /** A computer opened its connection: it starts with no say, until it tells us otherwise. Whatever the last connection left is closed. */
    async connected(ref: DeviceRef) {
      const old = states.get(ref.id);
      states.set(ref.id, {
        ref,
        ownerAccess: false,
        screen: false,
        botRuns: false,
        approvals: new Map(),
      });
      if (old) {
        engines?.gone(ref.id);
        await closeAll(old, "cancelled");
      }
    },
    /** The computer's connection ended (or it was revoked): everything it showed is withdrawn. */
    async gone(deviceId: string) {
      const state = states.get(deviceId);
      if (!state) return;
      states.delete(deviceId);
      engines?.gone(deviceId);
      const had = state.ownerAccess;
      await closeAll(state, "cancelled");
      if (had) tell(state.ref);
    },
    /** What the computer said. A message for a computer that is not connected here is ignored. */
    async handle(deviceId: string, notice: DeviceNotice) {
      const state = states.get(deviceId);
      if (!state) return;
      if (notice.type === "capabilities") {
        const screen = notice.ownerAccess && notice.screen === true;
        const botRuns = notice.botRuns === true;
        const changed =
          state.ownerAccess !== notice.ownerAccess ||
          state.screen !== screen ||
          state.botRuns !== botRuns;
        state.ownerAccess = notice.ownerAccess;
        state.screen = screen;
        state.botRuns = botRuns;
        // The person took the say back: what was shown is withdrawn at once.
        if (!notice.ownerAccess) await closeAll(state, "cancelled");
        if (changed) tell(state.ref);
        return;
      }
      // What a command the person started prints, and how it ended: the terminal checks it is that computer's own run.
      if (notice.type === "run_output") return void runs?.output(deviceId, notice.id, notice.chunk);
      if (notice.type === "run_end") return void runs?.end(deviceId, notice);
      if (notice.type === "engine_out" || notice.type === "engine_err")
        return void engines?.out(
          deviceId,
          notice.id,
          notice.type === "engine_out" ? "out" : "err",
          notice.data,
        );
      if (notice.type === "engine_end") return void engines?.end(deviceId, notice);
      if (notice.type === "approval_closed") {
        if (state.approvals.delete(notice.id))
          await quietly(cards.close(state.ref, notice.id, "resolved"));
        return;
      }
      // A request is shown only while the computer takes answers, and only if it still waits, once, and not in a flood.
      if (!state.ownerAccess || state.approvals.has(notice.id)) return;
      for (const [id, a] of state.approvals) if (!live(a)) state.approvals.delete(id);
      if (state.approvals.size >= MAX_OPEN) return;
      const { type: _type, ...approval } = notice;
      const shown: MirroredApproval = {
        ...approval,
        expiresAt: Math.min(approval.expiresAt, now() + MAX_LIFETIME_MS),
      };
      if (!live(shown)) return;
      state.approvals.set(shown.id, shown);
      await quietly(cards.raise(state.ref, shown));
    },
    /** Whether the computer takes answers from the person's other devices now. */
    ownerAccess: (deviceId: string) => states.get(deviceId)?.ownerAccess === true,
    /** Whether the computer can show its screen to the person's other devices now. */
    screen: (deviceId: string) => states.get(deviceId)?.screen === true,
    /** Whether the person let the computer run their bots now. */
    botRuns: (deviceId: string) => states.get(deviceId)?.botRuns === true,
    isOpen,
    /**
     * Sends the person's answer to their computer. False when it cannot be sent: the request is gone or expired, the computer stopped taking
     * answers or disconnected, or it is another person's computer.
     */
    answer(userId: string, deviceId: string, approvalId: string, decision: OwnerDecision): boolean {
      const state = states.get(deviceId);
      if (!state || state.ref.ownerUserId !== userId || !isOpen(deviceId, approvalId)) return false;
      return hub.send(deviceId, orderText({ type: "decide", id: approvalId, decision }));
    },
  };
  // However the connection ends (it dropped, or the computer was removed), what it showed goes with it.
  hub.onGone((deviceId) => void quietly(channel.gone(deviceId)));
  return channel;
}
export type OwnerChannel = ReturnType<typeof createOwnerChannel>;
