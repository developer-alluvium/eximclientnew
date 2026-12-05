import { useState, useEffect, useRef, useCallback } from "react";
import {
  BASE_REPLAY_POINTS_PER_SEC,
  DEFAULT_REPLAY_SPEED,
  binarySearchTimeIndex,
  computeLodProgressRatio,
} from "./gpsMath";

/**
 * Time-based RAF playback clock (`elapsed += dt * speed`) for Completed trips.
 * Uses precomputed cumulative time/distance arrays (`replayLookup`) + O(log n) binary search,
 * drives GPU line progress via exact active-LOD distance mapping, and pauses on hidden tabs.
 */
export function useReplayClock({
  isCompleted,
  points,
  replayLookup,
  mapReady,
  mapRef,
  mapReadyRef,
  displayPointsRef,
  activeLodMetaRef,
  syncedRoutePointsRef,
  truckAnimStateRef,
  syncRouteLayers,
  syncCompletedRouteProgress,
  updateMarkersDirect,
}) {
  const [playbackIdx, setPlaybackIdx] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState(DEFAULT_REPLAY_SPEED);

  const playbackIdxRef = useRef(0);
  const playbackTimeMsRef = useRef(0);
  const playbackSpeedRef = useRef(DEFAULT_REPLAY_SPEED);
  const replayLookupRef = useRef(replayLookup);
  replayLookupRef.current = replayLookup;
  const activeReplayTipRef = useRef({ floorIdx: 0, ceilIdx: 0, frac: 0 });

  useEffect(() => {
    playbackIdxRef.current = playbackIdx;
  }, [playbackIdx]);

  useEffect(() => {
    playbackSpeedRef.current = playbackSpeed;
  }, [playbackSpeed]);

  // Smooth 60fps binary-search playback clock with tab-visibility pause + catch-up
  useEffect(() => {
    if (!isPlaying || !isCompleted || points.length <= 1) return undefined;

  const lookup = replayLookupRef.current;
    const replayTimeMs = lookup?.replayTimeMs;
    const totalReplayMs = lookup?.totalReplayMs || 0;
    const maxIdx = points.length - 1;

    // Preserve familiar ~4 pts/sec nominal pace at 1x mapped onto chronological replay time
    const msPerSecAt1x =
      totalReplayMs > 0
        ? totalReplayMs / Math.max(0.5, maxIdx / BASE_REPLAY_POINTS_PER_SEC)
        : 0;

    let rafId = null;
    let lastFrameTime = performance.now();
    let hiddenAtMs = null;
    let lastCommittedIdx = playbackIdxRef.current;
    let lastUiSyncMs = 0;

    const advanceAndRender = (dtSec, nowMs = performance.now()) => {
      let floorIdx = 0;
      let ceilIdx = 0;
      let frac = 0;
      let isEnd = false;

      if (replayTimeMs && replayTimeMs.length === points.length && totalReplayMs > 0) {
        const nextMs = Math.min(
          totalReplayMs,
          playbackTimeMsRef.current + dtSec * msPerSecAt1x * playbackSpeedRef.current
        );
        playbackTimeMsRef.current = nextMs;
        isEnd = nextMs >= totalReplayMs;
        floorIdx = isEnd ? maxIdx : binarySearchTimeIndex(replayTimeMs, nextMs);
        ceilIdx = Math.min(maxIdx, floorIdx + 1);
        const spanMs = Math.max(1, replayTimeMs[ceilIdx] - replayTimeMs[floorIdx]);
        frac = floorIdx >= maxIdx ? 0 : Math.min(1, Math.max(0, (nextMs - replayTimeMs[floorIdx]) / spanMs));
      } else {
        isEnd = true;
        floorIdx = maxIdx;
        ceilIdx = maxIdx;
      }

      const p1 = points[floorIdx];
      const p2 = points[ceilIdx];
      const interpLng = p1.lng + (p2.lng - p1.lng) * frac;
      const interpLat = p1.lat + (p2.lat - p1.lat) * frac;
      activeReplayTipRef.current = { floorIdx, ceilIdx, frac };

      const progressRatio = isEnd
        ? 1
        : computeLodProgressRatio(activeLodMetaRef?.current, points, floorIdx, ceilIdx, frac);

      const shouldSyncUi =
        isEnd || (floorIdx !== lastCommittedIdx && nowMs - lastUiSyncMs >= 95);

      if (mapRef.current && mapReadyRef.current) {
        if (isEnd) {
          updateMarkersDirect(mapRef.current, points, maxIdx, 0, null, {
            isPlaybackFrame: true,
            isPlaybackEnd: true,
          });
          syncCompletedRouteProgress?.(mapRef.current, 1);
        } else {
          updateMarkersDirect(
            mapRef.current,
            points,
            floorIdx,
            0,
            [interpLng, interpLat],
            {
              replaySegNextIdx: ceilIdx,
              dtSec,
              isPlaybackFrame: true,
              speed: playbackSpeedRef.current,
            }
          );
          syncCompletedRouteProgress?.(mapRef.current, progressRatio, [interpLng, interpLat]);
        }
      }

      if (shouldSyncUi && floorIdx !== lastCommittedIdx) {
        lastCommittedIdx = floorIdx;
        lastUiSyncMs = nowMs;
        setPlaybackIdx(floorIdx);
      }

      if (isEnd) {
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
      if (advanceAndRender(dtSec, now)) {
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
        const nowMs = performance.now();
        const awaySec = Math.max(0, (nowMs - hiddenAtMs) / 1000);
        hiddenAtMs = null;
        lastFrameTime = nowMs;
        const shouldContinue = advanceAndRender(awaySec, nowMs);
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
    activeLodMetaRef,
    truckAnimStateRef,
    syncRouteLayers,
    syncCompletedRouteProgress,
    updateMarkersDirect,
  ]);

  // Keep map route & marker synced on initial load, completed trip switch, style reload, or manual scrub
  useEffect(() => {
    if (!isCompleted || isPlaying || !mapReady || !mapRef.current || points.length === 0) {
      return;
    }
    const idx = Math.min(Math.max(0, playbackIdx), points.length - 1);
    const needsRouteSync =
      syncedRoutePointsRef && syncedRoutePointsRef.current !== points;
    if (needsRouteSync) {
      syncRouteLayers(mapRef.current, points, displayPointsRef.current, idx, true);
    }
    const progressRatio = computeLodProgressRatio(
      activeLodMetaRef?.current,
      points,
      idx,
      idx,
      0
    );
    const tipPt = points[idx];
    syncCompletedRouteProgress?.(
      mapRef.current,
      progressRatio,
      tipPt ? [tipPt.lng, tipPt.lat] : null
    );
    updateMarkersDirect(mapRef.current, points, idx, 0);
  }, [
    isCompleted,
    isPlaying,
    mapReady,
    mapRef,
    displayPointsRef,
    activeLodMetaRef,
    syncedRoutePointsRef,
    points,
    playbackIdx,
    syncRouteLayers,
    syncCompletedRouteProgress,
    updateMarkersDirect,
  ]);

  const syncTimeToIndex = useCallback((idx) => {
    const arr = replayLookupRef.current?.replayTimeMs;
    if (arr && arr.length > 0) {
      const clamped = Math.min(Math.max(0, idx), arr.length - 1);
      playbackTimeMsRef.current = arr[clamped] || 0;
      activeReplayTipRef.current = { floorIdx: clamped, ceilIdx: clamped, frac: 0 };
    } else {
      playbackTimeMsRef.current = 0;
      activeReplayTipRef.current = { floorIdx: 0, ceilIdx: 0, frac: 0 };
    }
  }, []);

  const preparePlaybackFromIndex = useCallback(
    (idx = null) => {
      if (points.length <= 1) return 0;
      const nextIdx =
        idx != null
          ? Math.min(Math.max(0, idx), points.length - 1)
          : playbackIdxRef.current >= points.length - 1
            ? 0
            : playbackIdxRef.current;
      playbackIdxRef.current = nextIdx;
      syncTimeToIndex(nextIdx);
      setPlaybackIdx(nextIdx);
      return nextIdx;
    },
    [points.length, syncTimeToIndex]
  );

  const handlePlayToggle = useCallback(() => {
    if (points.length <= 1) return;
    if (playbackIdxRef.current >= points.length - 1) {
      playbackTimeMsRef.current = 0;
      activeReplayTipRef.current = { floorIdx: 0, ceilIdx: 0, frac: 0 };
      setPlaybackIdx(0);
    } else {
      syncTimeToIndex(playbackIdxRef.current);
    }
    setIsPlaying((p) => !p);
  }, [points.length, syncTimeToIndex]);

  const handleSeek = useCallback(
    (nextIdx) => {
      const clamped = Math.max(0, Number(nextIdx) || 0);
      setIsPlaying(false);
      syncTimeToIndex(clamped);
      setPlaybackIdx(clamped);
    },
    [syncTimeToIndex]
  );

  const handleReset = useCallback(() => {
    setIsPlaying(false);
    playbackTimeMsRef.current = 0;
    activeReplayTipRef.current = { floorIdx: 0, ceilIdx: 0, frac: 0 };
    setPlaybackIdx(0);
  }, []);

  const resetReplayForNewLoad = useCallback(() => {
    setIsPlaying(false);
    playbackTimeMsRef.current = 0;
    activeReplayTipRef.current = { floorIdx: 0, ceilIdx: 0, frac: 0 };
    playbackSpeedRef.current = DEFAULT_REPLAY_SPEED;
    setPlaybackSpeed(DEFAULT_REPLAY_SPEED);
    setPlaybackIdx(0);
  }, []);

  const syncCompletedEnd = useCallback((loadedPoints, loadedLookup = null) => {
    const endIdx = Math.max(0, (loadedPoints?.length || 1) - 1);
    const activeLookup = loadedLookup || replayLookupRef.current;
    if (loadedLookup) replayLookupRef.current = loadedLookup;
    const arr = activeLookup?.replayTimeMs;
    playbackTimeMsRef.current = arr && arr.length > endIdx ? arr[endIdx] : 0;
    activeReplayTipRef.current = { floorIdx: endIdx, ceilIdx: endIdx, frac: 0 };
    setPlaybackIdx(endIdx);
  }, []);

  return {
    playbackIdx,
    playbackIdxRef,
    activeReplayTipRef,
    isPlaying,
    setIsPlaying,
    playbackSpeed,
    setPlaybackSpeed,
    preparePlaybackFromIndex,
    handlePlayToggle,
    handleSeek,
    handleReset,
    resetReplayForNewLoad,
    syncCompletedEnd,
  };
}
