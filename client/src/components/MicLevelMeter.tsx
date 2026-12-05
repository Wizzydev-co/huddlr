import { useEffect, useRef } from "react";
import { probeTrack } from "../lib/audioLevel";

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

    const probe = probeTrack(track);
    let smoothed = 0;
    let frame = 0;
    const tick = () => {
      const level = probe.read();
      // Rise instantly, fall slowly, so the meter doesn't flicker.
      smoothed = level > smoothed ? level : smoothed * 0.85 + level * 0.15;
      paint(track.enabled ? smoothed : 0);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      probe.disconnect();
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
