/** Shared helpers for reading audio levels with the Web Audio API. */

let sharedContext: AudioContext | null = null;

/** One AudioContext for level analysis across the app (browsers limit how many can exist). */
export function getAudioContext(): AudioContext {
  if (!sharedContext || sharedContext.state === "closed") {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    sharedContext = new Ctx();
  }
  // A context created without a user gesture can start suspended.
  if (sharedContext.state === "suspended") void sharedContext.resume().catch(() => {});
  return sharedContext;
}

export interface LevelProbe {
  /** Current level, 0 (silence, ≤ -60 dBFS) to 1 (full scale). */
  read: () => number;
  disconnect: () => void;
}

/** Attach an AnalyserNode to a track. The analyser isn't connected to the speakers, so nothing is played. */
export function probeTrack(track: MediaStreamTrack, ctx = getAudioContext()): LevelProbe {
  const source = ctx.createMediaStreamSource(new MediaStream([track]));
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.3;
  source.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  return {
    read: () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const rms = Math.sqrt(sum / samples.length);
      const db = 20 * Math.log10(rms || 1e-8);
      return Math.min(1, Math.max(0, (db + 60) / 60));
    },
    disconnect: () => {
      source.disconnect();
      analyser.disconnect();
    },
  };
}
