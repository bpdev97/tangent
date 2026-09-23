import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

it.layer(NodeServices.layer)("relay image", (it) => {
  it.effect("copies the local imports of the root Vite config before packing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = path.resolve(import.meta.dirname, "..");
      const config = yield* fs.readFileString(path.join(root, "vite.config.ts"));
      const dockerfile = yield* fs.readFileString(path.join(root, "apps/push-relay/Dockerfile"));
      const beforePack = dockerfile.split("RUN cd apps/push-relay")[0]!;
      const sources = beforePack
        .split("\n")
        .filter((line) => line.startsWith("COPY "))
        .flatMap((line) => line.split(/\s+/).slice(1, -1));
      const imports = Array.from(
        config.matchAll(/from ["']\.\/([^"']+)["']/g),
        (match) => match[1]!,
      );
      expect(imports.length).toBeGreaterThan(0);
      for (const file of imports) expect(sources).toContain(file);
    }),
  );
});
