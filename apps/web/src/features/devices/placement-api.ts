import { call } from "../chat/chat-client";

/** Where a bot's engine runs: on the server, or on one of its owner's computers. */
export type Placement = {
  placement: "server" | "computer";
  /** The computer, while there is one (null on the server, or when the computer was removed). */
  deviceId: string | null;
  deviceName: string | null;
};

export const placementApi = {
  read: (botId: string) => call<Placement>(`/api/bots/${encodeURIComponent(botId)}/placement`),
  /** `null` puts the bot back on the server. */
  set: (botId: string, deviceId: string | null) =>
    call<Placement>(`/api/bots/${encodeURIComponent(botId)}/placement`, "PUT", { deviceId }),
};
