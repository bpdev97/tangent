import type VoiceActivity from "../../widgets/TangentVoiceActivity";

function callTitle(title: string) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Personal voice controls stay outside upstream catalogs.
  return title.trim().replace(/\s+/g, " ").slice(0, 160) || "New chat";
}

// The card belongs only to this local call. Don't register a token with the agent relay.
export function startCallActivity(
  startedAt: number,
  title: string,
  mute: (muted: boolean) => void,
  hangUp: () => void,
) {
  try {
    const { addUserInteractionListener } = require("expo-widgets") as typeof import("expo-widgets");
    const calls = (
      require("../../widgets/TangentVoiceActivity") as { default: typeof VoiceActivity }
    ).default;
    calls.dismissEnded();
    for (const stale of calls.getInstances()) void stale.end("immediate").catch(() => {});
    const limit = new Date(startedAt + 30 * 60 * 1000);
    let status = { startedAt, muted: false, title: callTitle(title) };
    const card = calls.start(status, undefined, limit);
    const id = card.getId();
    const listener = addUserInteractionListener(({ source, target }) => {
      if (source !== id) return;
      if (target === "hang-up") hangUp();
      if (target === "mute" || target === "unmute") mute(target === "mute");
    });
    function update(next: typeof status) {
      if (next.title === status.title && next.muted === status.muted) return;
      status = next;
      void card.update(status, limit).catch(() => {});
    }
    return {
      rename(title: string) {
        update({ ...status, title: callTitle(title) });
      },
      mute(muted: boolean) {
        update({ ...status, muted });
      },
      end() {
        listener.remove();
        void card.end("immediate").catch(() => {});
      },
    };
  } catch {
    // Live Activities may be disabled, or the dev client may lack the extension.
    return undefined;
  }
}
