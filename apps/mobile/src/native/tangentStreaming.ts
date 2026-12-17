// Tangent(FORK-LIVE-001)
import { createContext, useContext } from "react";

export const StreamingMessage = createContext(false);

// Native ease-out reaches 90% opacity in ~680 ms. A timed fade also settles during pauses in speech.
const streamingConfig = { smooth: true, animation: { type: "fade", duration: 1000 } } as const;

export function useMessageStreaming() {
  const streaming = useContext(StreamingMessage);
  return { streaming, streamingConfig };
}
