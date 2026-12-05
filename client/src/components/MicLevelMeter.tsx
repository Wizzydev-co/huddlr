import { useEffect, useRef } from "react";

const SEGMENTS = 12;

// Written out in full so Tailwind can see them.
const litClass = (i: number) =>
  i < SEGMENTS * 0.7 ? "[&.is-lit]:bg-accent" : i < SEGMENTS * 0.9 ? "[&.is-lit]:bg-amber-400" : "[&.is-lit]:bg-danger";

/**
 * Live input level for a mic track, read with a Web Audio AnalyserNode.
 * Updates the DOM directly each frame instead of re-rendering React.
 */
export default function MicLevelMeter({ track, className = "" }: { track: MediaStreamTrack | null; className?: string }) {
  const meterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const meter = meterRef.current;
    if (!meter) return;
    const paint = (level: number) => {
      const lit = Math.round(level * SEGMENTS);
      meter.dataset.level = level.toFixed(3);
      meter.setAttribute("aria-valuenow", String(Math.round(level * 100)));
      Array.from(meter.children).forEach((seg, i) => seg.classList.toggle("is-lit", i < lit));
    };
    paint(0);
    if (!track || track.readyState === "ended") return;

    const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.3;
    source.connect(analyser); // not connected to the speakers, so no echo
    const samples = new Float32Array(analyser.fftSize);

    let smoothed = 0;
    let frame = 0;
    const tick = () => {
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const s of samples) sum += s * s;
      const rms = Math.sqrt(sum / samples.length);
      // Map roughly -60 dBFS..0 dBFS onto 0..1; fall slowly so the meter doesn't flicker.
      const db = 20 * Math.log10(rms || 1e-8);
      const level = Math.min(1, Math.max(0, (db + 60) / 60));
      smoothed = level > smoothed ? level : smoothed * 0.85 + level * 0.15;
      paint(track.enabled ? smoothed : 0);
      frame = requestAnimationFrame(tick);
    };
    // A context created without a user gesture can start suspended.
    void ctx.resume().catch(() => {});
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      source.disconnect();
      void ctx.close();
    };
  }, [track]);

  return (
    <div
      ref={meterRef}
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={100}
      data-testid="mic-meter"
      className={`flex h-2 gap-1 ${className}`}
    >
      {Array.from({ length: SEGMENTS }, (_, i) => (
        <span
          key={i}
          className={`flex-1 rounded-full bg-surface-overlay transition-colors duration-75 ${litClass(i)}`}
        />
      ))}
    </div>
  );
}
