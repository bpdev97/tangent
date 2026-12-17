// Two quiet tones generated locally. No audio input or network is needed.
export async function testLiveSpeaker() {
  const context = new AudioContext();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Audio output stalled")), 3000);
      }),
      context.resume().then(
        () =>
          new Promise<void>((resolve) => {
            const buffer = context.createBuffer(1, 14400, 24000);
            const samples = buffer.getChannelData(0);
            for (let i = 0; i < samples.length; i++) {
              const t = (i % 7200) / 24000;
              const hz = i < 7200 ? 523.25 : 659.25;
              samples[i] =
                0.145 * Math.sin(2 * Math.PI * hz * t) * Math.sin((Math.PI * t) / 0.3) ** 2;
            }
            const source = context.createBufferSource();
            source.buffer = buffer;
            source.connect(context.destination);
            source.onended = () => resolve();
            source.start();
          }),
      ),
    ]);
  } finally {
    clearTimeout(timer);
    await context.close();
  }
}
