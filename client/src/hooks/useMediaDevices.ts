import { useCallback, useEffect, useState } from "react";

export interface MediaDeviceLists {
  cameras: MediaDeviceInfo[];
  microphones: MediaDeviceInfo[];
  speakers: MediaDeviceInfo[];
  /** Re-read the list, e.g. after permission is granted and labels become visible. */
  refresh: () => Promise<void>;
}

/** Lists cameras, mics and speakers, and keeps the lists current as devices are plugged in or out. */
export function useMediaDevices(): MediaDeviceLists {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);

  const refresh = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      setDevices(await navigator.mediaDevices.enumerateDevices());
    } catch (err) {
      console.warn("[media] enumerateDevices failed", err);
    }
  }, []);

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md) return;
    void refresh();
    md.addEventListener("devicechange", refresh);
    return () => md.removeEventListener("devicechange", refresh);
  }, [refresh]);

  // Before permission is granted, browsers return placeholder entries with an empty deviceId.
  const usable = devices.filter((d) => d.deviceId);
  return {
    cameras: usable.filter((d) => d.kind === "videoinput"),
    microphones: usable.filter((d) => d.kind === "audioinput"),
    speakers: usable.filter((d) => d.kind === "audiooutput"),
    refresh,
  };
}
