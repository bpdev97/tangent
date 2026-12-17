import type { LiveKeyInput } from "@t3tools/contracts/tangentVoice";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

const filename = "openai-live.key";
const valid = (key: string) => key.length <= 1024 && /^sk-(?!or-)\S+$/.test(key);
export const readLiveKey = Effect.fn("TangentLive.key")(
  function* (baseDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(baseDir, filename);
    const info = yield* fs.stat(file);
    if (info.type !== "File" || (info.mode & 0o077) !== 0 || info.size > 1024) return null;
    const key = (yield* fs.readFileString(file)).trim();
    return valid(key) ? key : null;
  },
  Effect.orElseSucceed(() => null),
);

export const liveKeySettings = Effect.fn("TangentLive.settings")(
  function* (baseDir: string, { change }: LiveKeyInput) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(baseDir, filename);
    if (change === "remove") yield* fs.remove(file, { force: true });
    else if (change !== "status") {
      const key = Redacted.value(change.key).trim();
      if (!valid(key)) return "invalid" as const;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const dir = yield* fs.makeTempDirectoryScoped({
            directory: baseDir,
            prefix: ".live-key-",
          });
          const temp = path.join(dir, "key");
          yield* fs.writeFileString(temp, key, { mode: 0o600 });
          yield* fs.rename(temp, file);
        }),
      );
    }
    return (yield* readLiveKey(baseDir)) ? ("configured" as const) : ("missing" as const);
  },
  Effect.orElseSucceed(() => "error" as const),
);
