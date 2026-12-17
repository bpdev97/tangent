import { requireNativeModule } from "expo";

interface Output {
  startOutput(id: string): Promise<void>;
  play(id: string, data: string): void;
  stop(id: string): void;
}
let counter = 0;
export function previewLiveVoice(
  ticket: () => Promise<string>,
  voice: string,
  change: (value: "connecting" | "playing" | "idle" | "error") => void,
) {
  const id = String(++counter);
  let heard = false,
    closed = false;
  let socket: WebSocket | undefined;
  let output: Output | undefined;
  const limit = setTimeout(() => stop(true), 16000);
  function stop(error = false) {
    if (closed) return;
    closed = true;
    clearTimeout(limit);
    socket?.close();
    output?.stop(id);
    change(error ? "error" : "idle");
  }
  async function play() {
    output = requireNativeModule<Output>("TangentLiveAudio");
    await output.startOutput(id);
    if (closed) return output.stop(id);
    const url = new URL(await ticket());
    if (closed) return;
    url.pathname = "/ws/tangent-live-sample";
    url.searchParams.set("voice", voice);
    url.searchParams.set("provider", "openai");
    const ws = new WebSocket(url.toString());
    socket = ws;
    ws.onmessage = ({ data }) => {
      if (closed || typeof data !== "string") return;
      if (!heard && /[^A=]/.test(data)) {
        heard = true;
        change("playing");
      }
      if (heard) output?.play(id, data);
    };
    ws.onerror = () => stop(true);
    ws.onclose = () => stop(!heard);
  }
  change("connecting");
  void play().catch(() => stop(true));
  return () => stop();
}
