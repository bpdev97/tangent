import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react";

import { useFileUrl } from "./useFileUrl";
// Tangent(FORK-DMG-001)
import { downloadWorkspaceFile } from "./tangentFileDownload";

export function useFileDownload(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const fileUrl = useFileUrl(environmentId);
  if (fileUrl === null) return null;
  return (cwd: string, filePath: string | Promise<string>) =>
    void downloadWorkspaceFile(m, async () => {
      const path = await filePath;
      return { source: await fileUrl(cwd, path), name: path.split(/[\\/]/).at(-1) || path };
    });
}
