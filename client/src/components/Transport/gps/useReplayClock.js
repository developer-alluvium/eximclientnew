import { useState, useEffect, useRef, useCallback } from "react";
import {
  BASE_REPLAY_POINTS_PER_SEC,
  DEFAULT_REPLAY_SPEED,
  computeBearingDeg,
} from "./gpsMath";

/**
 * Time-based RAF playback clock (`elapsed += dt * speed`) for Completed trips.
 * Supports immediate mid-play speed changes with no jump/reset, pauses when tab
 * is hidden (`visibilitychange`) and catches up cleanly on return.
 */
export function useReplayClock({
  isCompleted,
  points,
  mapReady,
  mapRef,
  mapReadyRef,
  displayPointsRef,
  truckAnimStateRef,
  syncRouteLayers,
  updateMarkersDirect,
}) {
  const [playbackIdx, setPlaybackIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(DEFAULT_REPLAY_SPEED);

  const playbackIdxRef = useRef(0);
  const playbackProgressRef = useRef(0);
  const playbackSpeedRef = useRef(DEFAULT_REPLAY_SPEED);

  useEffect(() => {
    playbackIdxRef.current = playbackIdx;
  }, [playbackIdx]);

  useEffect(() => {
    playbackSpeedRef.current = playbackSpeed;
  }, [playbackSpeed]);

  // Smooth 60fps time-based playback clock with tab-visibility pause + catch-up
  useEffect(() => {
    if (!isPlaying || !isCompleted || points.length <= 1) return undefined;

    let rafId = null;
    let lastFrameTime = performance.now();
    let hiddenAtMs = null;
    let lastCommittedIdx = Math.floor(playbackProgressRef.current);

    const advanceAndRender = (dtSec) => {
      const maxIdx = points.length - 1;
      const nextProgress = Math.min(
        maxIdx,
        playbackProgressRef.current +
          dtSec * BASE_REPLAY_POINTS_PER_SEC * playbackSpeedRef.current
      );
      playbackProgressRef.current = nextProgress;

      const floorIdx = Math.floor(nextProgress);
      const ceilIdx = Math.min(maxIdx, floorIdx + 1);
      const frac = nextProgress - floorIdx;

      const p1 = points[floorIdx];
      const p2 = points[ceilIdx];
      const interpLng = p1.lng + (p2.lng - p1.lng) * frac;
      const interpLat = p1.lat + (p2.lat - p1.lat) * frac;
      const segBearing =
        Math.abs(p2.lng - p1.lng) > 1e-6 || Math.abs(p2.lat - p1.lat) > 1e-6
          ? computeBearingDeg(p1, p2)
          : truckAnimStateRef.current.bearing || 0;

      if (mapRef.current && mapReadyRef.current) {
        updateMarkersDirect(
          mapRef.current,
          points,
          floorIdx,
          0,
          [interpLng, interpLat],
          segBearing
        );
        if (floorIdx !== lastCommittedIdx) {
          syncRouteLayers(mapRef.current, points, displayPointsRef.current, floorIdx);
        }
      }

      if (floorIdx !== lastCommittedIdx) {
        lastCommittedIdx = floorIdx;
        setPlaybackIdx(floorIdx);
      }

      if (nextProgress >= maxIdx) {
        setPlaybackIdx(maxIdx);
        setIsPlaying(false);
        return false;
      }
      return true;
    };

    const tick = (now) => {
      if (document.hidden) {
        rafId = null;
        return;
      }
      const dtSec = Math.min(0.1, Math.max(0, (now - lastFrameTime) / 1000));
      lastFrameTime = now;
      if (advanceAndRender(dtSec)) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtMs = performance.now();
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else if (hiddenAtMs != null) {
        const awaySec = Math.max(0, (performance.now() - hiddenAtMs) / 1000);
        hiddenAtMs = null;
        lastFrameTime = performance.now();
        const shouldContinue = advanceAndRender(awaySec);
        if (shouldContinue && !rafId) {
          rafId = requestAnimationFrame(tick);
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    if (!document.hidden) {
      rafId = requestAnimationFrame(tick);
    } else {
      hiddenAtMs = performance.now();
    }

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    isPlaying,
    isCompleted,
    points,
    mapRef,
    mapReadyRef,
    displayPointsRef,
    truckAnimStateRef,
    syncRouteLayers,
    updateMarkersDirect,
  ]);

  // Keep map route & marker synced on initial load or manual slider scrub when paused
  useEffect(() => {
    if (!isCompleted || isPlaying || !mapReady || !mapRef.current || points.length === 0) {
      return;
    }
    const idx = Math.min(Math.max(0, playbackIdx), points.length - 1);
    syncRouteLayers(mapRef.current, points, displayPointsRef.current, idx);
    updateMarkersDirect(mapRef.current, points, idx, 0);
  }, [
    isCompleted,
    isPlaying,
    mapReady,
    mapRef,
    displayPointsRef,
    points,
    playbackIdx,
    syncRouteLayers,
    updateMarkersDirect,
  ]);

  const handlePlayToggle = useCallback(() => {
    if (points.length <= 1) return;
    if (playbackIdxRef.current >= points.length - 1) {
      playbackProgressRef.current = 0;
      setPlaybackIdx(0);
    } else {
      playbackProgressRef.current = playbackIdxRef.current;
    }
    setIsPlaying((p) => !p);
  }, [points.length]);

  const handleSeek = useCallback((nextIdx) => {
    const clamped = Math.max(0, Number(nextIdx) || 0);
    setIsPlaying(false);
    playbackProgressRef.current = clamped;
    setPlaybackIdx(clamped);
  }, []);

  const handleReset = useCallback(() => {
    setIsPlaying(false);
    playbackProgressRef.current = 0;
    setPlaybackIdx(0);
  }, []);

  const resetReplayForNewLoad = useCallback(() => {
    setIsPlaying(false);
    playbackProgressRef.current = 0;
    setPlaybackIdx(0);
  }, []);

  const syncCompletedEnd = useCallback((loadedPoints) => {
    const endIdx = Math.max(0, (loadedPoints?.length || 1) - 1);
    playbackProgressRef.current = endIdx;
    setPlaybackIdx(endIdx);
  }, []);

  return {
    playbackIdx,
    playbackIdxRef,
    isPlaying,
    playbackSpeed,
    setPlaybackSpeed,
    handlePlayToggle,
    handleSeek,
    handleReset,
    resetReplayForNewLoad,
    syncCompletedEnd,
  };
}
