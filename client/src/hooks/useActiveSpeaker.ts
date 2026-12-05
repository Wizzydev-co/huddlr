import { useEffect, useRef, useState } from "react";
import { getAudioContext, probeTrack, type LevelProbe } from "../lib/audioLevel";

export interface AudioSource {
  id: string;
  track: MediaStreamTrack | null;
}

/** Level (0–1) treated as speech. ≈ -36 dBFS with the probe's -60..0 dB scale. */
const SPEAKING_LEVEL = 0.4;
/**
 * Speech has short gaps between syllables and words; treat someone as still talking
 * for this long after the last loud sample.
 */
const HANGOVER_MS = 400;
/** Someone must be the loudest speaker this long before the highlight moves to them. */
const SWITCH_AFTER_MS = 300;
/** Keep the highlight at least this long once it moves, so it doesn't flicker between people. */
const MIN_HOLD_MS = 800;
/** Drop the highlight after this much silence. */
const RELEASE_AFTER_MS = 1200;
const SAMPLE_EVERY_MS = 50;
/** Per-sample decay of the smoothed level, so the loudest-speaker comparison doesn't flicker. */
const DECAY = 0.9;

/**
 * Returns the id of whoever is speaking, debounced so the highlight doesn't jump around.
 * Measures each source's audio with a Web Audio analyser.
 */
export function useActiveSpeaker(sources: AudioSource[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  const probes = useRef(new Map<string, { track: MediaStreamTrack; probe: LevelProbe }>());

  // Keep one probe per source, rebuilt when its track changes.
  const key = sources.map((s) => `${s.id}:${s.track?.id ?? ""}`).join("|");
  useEffect(() => {
    const map = probes.current;
    const wanted = new Map(sources.filter((s) => s.track && s.track.readyState === "live").map((s) => [s.id, s.track!]));
    for (const [id, entry] of map) {
      if (wanted.get(id) !== entry.track) {
        entry.probe.disconnect();
        map.delete(id);
      }
    }
    for (const [id, track] of wanted) {
      if (map.has(id)) continue;
      try {
        map.set(id, { track, probe: probeTrack(track, getAudioContext()) });
      } catch (err) {
        console.warn("[speaker] can't measure", id, err);
      }
    }
  }, [key]);

  useEffect(() => {
    const map = probes.current;
    let current: string | null = null;
    let currentSince = 0;
    let candidate: string | null = null;
    let candidateSince = 0;
    const lastHeard = new Map<string, number>();
    const smoothed = new Map<string, number>();

    const timer = window.setInterval(() => {
      const now = performance.now();
      let loudest: string | null = null;
      let loudestLevel = 0;
      for (const [id, { track, probe }] of map) {
        const level = track.enabled ? probe.read() : 0;
        const smooth = Math.max(level, (smoothed.get(id) ?? 0) * DECAY);
        smoothed.set(id, smooth);
        if (level >= SPEAKING_LEVEL) lastHeard.set(id, now);
        const talking = now - (lastHeard.get(id) ?? -Infinity) < HANGOVER_MS;
        if (talking && smooth > loudestLevel) {
          loudest = id;
          loudestLevel = smooth;
        }
      }

      if (loudest !== candidate) {
        candidate = loudest;
        candidateSince = now;
      }

      let next = current;
      if (current && (!map.has(current) || now - (lastHeard.get(current) ?? 0) > RELEASE_AFTER_MS)) next = null;
      if (
        candidate &&
        candidate !== next &&
        now - candidateSince >= SWITCH_AFTER_MS &&
        (next === null || now - currentSince >= MIN_HOLD_MS)
      ) {
        next = candidate;
      }
      if (next !== current) {
        current = next;
        currentSince = now;
        setActive(next);
      }
    }, SAMPLE_EVERY_MS);

    return () => window.clearInterval(timer);
  }, []);

  // Release every probe on unmount.
  useEffect(
    () => () => {
      for (const { probe } of probes.current.values()) probe.disconnect();
      probes.current.clear();
    },
    [],
  );

  return active;
}
