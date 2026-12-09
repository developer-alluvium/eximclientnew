import { useState, useEffect, useRef, useCallback } from "react";
import axios from "axios";
import { getCookie } from "../../../utils/cookies";
import {
  GPS_TELEMETRY_START_DATE_ISO,
  GPS_TELEMETRY_START_MS,
  MAX_RECONNECT_BACKOFF_MS,
  buildDisplayLods,
  buildReplayLookup,
  cleanPointsSequence,
  extractLoadedStartDate,
  extractOffloadedEndDate,
  isLoadedStageLabel,
  parseFlexibleDateTime,
  simplifyPointsForDisplay,
} from "./gpsMath";
import {
  appendPointsToTracker,
  createIncrementalTracker,
  getTrackerSnapshot,
} from "./tripAnalytics";

const REQUEST_TIMEOUT_MS = 15000;
const TRACKING_HISTORY_TIMEOUT_MS = 10000;
const MAX_COMPLETED_CACHE_ENTRIES = 20;
const FALLBACK_COMPLETED_WINDOW_MS = 4 * 24 * 60 * 60 * 1000;

// Session-scoped immutable Completed-trip caches (keyed by imei|start|end) + in-flight request dedupe
const completedTripCache = new Map();
const completedAliasMap = new Map();
const inflightCompletedMap = new Map();

const setBoundedCache = (cache, key, val) => {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, val);
  if (cache.size > MAX_COMPLETED_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
};

const EMPTY_REPLAY_LOOKUP = buildReplayLookup([]);
const EMPTY_DISPLAY_LODS = buildDisplayLods([]);

const deepFreeze = (obj) => {
  if (
    !obj ||
    typeof obj !== "object" ||
    obj instanceof Date ||
    ArrayBuffer.isView(obj) ||
    Object.isFrozen(obj)
  ) {
    return obj;
  }
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
};

const EMPTY_LIVE_SNAPSHOT = {
  count: 0,
  latestPoint: null,
  firstPoint: null,
  firstMovingPoint: null,
  currentStoppedSinceMs: null,
  startOdometer: null,
  endOdometer: null,
  distanceKm: null,
  analytics: { driveMin: 0, idleMin: 0, stopMin: 0, avgSpeed: 0, maxSpeed: 0 },
  events: [],
  longHalts: [],
  shortStops: [],
  overspeedCount: 0,
};

/**
 * Loads trip window & /history route, then opens SSE live stream with delta `since`
 * catch-up (including near-10k trips), deduplication at join, RAF-batched rendering,
 * visibility pause/catch-up, exponential backoff reconnect, and full unmount cleanup.
 */
export function useGpsStream({
  open,
  row,
  vehicleNo,
  rowGpsImei,
  isCompleted,
  mapRef,
  mapReadyRef,
  pointsRef,
  displayPointsRef,
  displayLodsRef,
  hasFittedInitialBoundsRef,
  syncRouteLayers,
  updateMarkersDirect,
  prefersReducedMotion,
  onResetPlaybackForLoad,
  onCompletedHistoryLoaded,
  onResetTruckAnimation,
}) {
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [streamStatus, setStreamStatus] = useState("idle"); // idle | connecting | live | reconnecting | error
  const [points, setPoints] = useState([]);
  const [replayLookup, setReplayLookup] = useState(EMPTY_REPLAY_LOOKUP);
  const [historySummary, setHistorySummary] = useState(null);
  const [trackingHistory, setTrackingHistory] = useState([]);
  const [tripWindow, setTripWindow] = useState({ start: null, end: null, endSource: "" });
  const [liveSnapshot, setLiveSnapshot] = useState(EMPTY_LIVE_SNAPSHOT);
  const [pingNowMs, setPingNowMs] = useState(() => Date.now());
  const [reloadNonce, setReloadNonce] = useState(0);

  const retryLoad = useCallback(() => {
    setReloadNonce((n) => n + 1);
  }, []);

  const eventSourceRef = useRef(null);
  const pendingSseQueueRef = useRef([]);
  const sseFlushRafRef = useRef(null);
  const kpiDirtyRef = useRef(false);
  const liveTrackerRef = useRef(createIncrementalTracker([], null));
  const lastReceivedTimeRef = useRef(null);
  const liveWindowMinMsRef = useRef(null);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(null);

  // Keep latest callbacks accessible without restarting the stream effect
  const callbacksRef = useRef({
    syncRouteLayers,
    updateMarkersDirect,
    prefersReducedMotion,
    onResetPlaybackForLoad,
    onCompletedHistoryLoaded,
    onResetTruckAnimation,
  });
  callbacksRef.current = {
    syncRouteLayers,
    updateMarkersDirect,
    prefersReducedMotion,
    onResetPlaybackForLoad,
    onCompletedHistoryLoaded,
    onResetTruckAnimation,
  };

  // 1-second UI tick: updates relative ping text, stale status, and throttles live KPI updates (<= 1/sec)
  useEffect(() => {
    if (!open || isCompleted) return undefined;
    const timer = setInterval(() => {
      setPingNowMs(Date.now());
      if (kpiDirtyRef.current) {
        kpiDirtyRef.current = false;
        setLiveSnapshot(getTrackerSnapshot(liveTrackerRef.current, pointsRef.current));
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [open, isCompleted, pointsRef]);

  // Load history + SSE stream (uses real GPS_IMEI if present, or resolves live by vehicleNo)
  useEffect(() => {
    const cleanVehicle = vehicleNo ? String(vehicleNo).trim() : "";
    const hasValidVehicle = Boolean(
      cleanVehicle && !["na", "n/a", "null", "undefined"].includes(cleanVehicle.toLowerCase())
    );
    const trackKey = rowGpsImei || (hasValidVehicle ? cleanVehicle : "");
    if (!open || !trackKey) {
      if (!trackKey && open) {
        setLoading(false);
        setErrorMsg("");
        setPoints([]);
        setReplayLookup(EMPTY_REPLAY_LOOKUP);
        setHistorySummary(null);
        setTrackingHistory([]);
        pointsRef.current = [];
        displayPointsRef.current = [];
        if (displayLodsRef) displayLodsRef.current = EMPTY_DISPLAY_LODS;
        liveTrackerRef.current = createIncrementalTracker([], null);
        setLiveSnapshot(EMPTY_LIVE_SNAPSHOT);
        setStreamStatus("idle");
      }
      return undefined;
    }

    let cancelled = false;
    const abortController = new AbortController();
    let initialSseSettleTimer = null;

    const clearInitialSseSettle = () => {
      if (initialSseSettleTimer) {
        clearTimeout(initialSseSettleTimer);
        initialSseSettleTimer = null;
      }
    };

    const closeStream = () => {
      clearInitialSseSettle();
      liveWindowMinMsRef.current = null;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (sseFlushRafRef.current) {
        cancelAnimationFrame(sseFlushRafRef.current);
        sseFlushRafRef.current = null;
      }
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      pendingSseQueueRef.current = [];
    };

    const flushPendingSsePoints = () => {
      sseFlushRafRef.current = null;
      if (cancelled) return;

      const queued = pendingSseQueueRef.current;
      if (!queued || queued.length === 0) return;
      pendingSseQueueRef.current = [];

      const rawList = pointsRef.current;
      const lastExisting = rawList.length > 0 ? rawList[rawList.length - 1] : null;
      const accepted = cleanPointsSequence(queued, lastExisting, {
        minMs: liveWindowMinMsRef.current,
      });
      if (accepted.length === 0) return;

      const baseIndex = rawList.length;
      for (let i = 0; i < accepted.length; i++) {
        const pt = accepted[i];
        rawList.push(pt);
        displayPointsRef.current.push({ ...pt, rawIndex: baseIndex + i });
      }

      if (displayPointsRef.current.length > 2500) {
        displayPointsRef.current = simplifyPointsForDisplay(rawList);
      }

      appendPointsToTracker(liveTrackerRef.current, accepted, false);
      lastReceivedTimeRef.current = accepted[accepted.length - 1].time;

      if (baseIndex === 0) {
        // Immediately expose first live points to UI so "No data in this period" never overlaps the drawn route
        clearInitialSseSettle();
        kpiDirtyRef.current = false;
        setLiveSnapshot(getTrackerSnapshot(liveTrackerRef.current, rawList));
        setTripWindow((prev) =>
          prev?.beforeTelemetryStart ? { ...prev, beforeTelemetryStart: false } : prev
        );
        setLoading(false);
      } else {
        kpiDirtyRef.current = true;
      }

      const map = mapRef.current;
      if (map && mapReadyRef.current) {
        const tipIdx = rawList.length - 1;
        const { syncRouteLayers: syncFn, updateMarkersDirect: markFn, prefersReducedMotion: reduced } =
          callbacksRef.current;
        syncFn(map, rawList, displayPointsRef.current, tipIdx);
        markFn(map, rawList, tipIdx, reduced || document.hidden ? 0 : 520);
      }
    };

    const scheduleSseFlush = () => {
      if (typeof document !== "undefined" && document.hidden) {
        // Pause offscreen RAF spins while tab is hidden; catch up immediately on visibilitychange
        return;
      }
      if (!sseFlushRafRef.current) {
        sseFlushRafRef.current = requestAnimationFrame(flushPendingSsePoints);
      }
    };

    const handleVisibilityChange = () => {
      if (cancelled || document.hidden) return;
      setPingNowMs(Date.now());
      if (pendingSseQueueRef.current.length > 0 && !sseFlushRafRef.current) {
        sseFlushRafRef.current = requestAnimationFrame(flushPendingSsePoints);
      }
      if (kpiDirtyRef.current) {
        kpiDirtyRef.current = false;
        setLiveSnapshot(getTrackerSnapshot(liveTrackerRef.current, pointsRef.current));
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    const loadGpsData = async () => {
      closeStream();
      reconnectAttemptRef.current = 0;
      lastReceivedTimeRef.current = null;
      kpiDirtyRef.current = false;

      const rawLrStart =
        row?.lr_generated_at ||
        row?.tr_createdAt ||
        row?.lr_created_at ||
        row?.tr_generated_at ||
        row?.lr_datetime ||
        row?.lr_timestamp ||
        row?.lr_date ||
        row?.document_date ||
        row?.createdAt;
      let lrFallbackDate = parseFlexibleDateTime(rawLrStart);
      if (!lrFallbackDate) {
        lrFallbackDate = new Date(Date.now() - (isCompleted ? 24 : 6) * 60 * 60 * 1000);
      }
      const rowLoadedHint =
        parseFlexibleDateTime(row?.loaded_at) ||
        (isLoadedStageLabel(row?.tracking_status)
          ? parseFlexibleDateTime(row?.tracking_status_date)
          : null);
      const startDate = rowLoadedHint || lrFallbackDate;
      const startIso = startDate.toISOString();

      const token = getCookie("access_token");
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      // Fast-path Completed trips: check session cache by imei + start + end (zero network refetch!)
      if (isCompleted) {
        const hintEndDate = row?.tracking_status_date
          ? parseFlexibleDateTime(row.tracking_status_date)
          : null;
        const hintEndIso = hintEndDate ? hintEndDate.toISOString() : "no-hint";
        const aliasKey = `${trackKey}|${startIso}|${hintEndIso}`;

        if (reloadNonce > 0) {
          const prevResolvedKey = completedAliasMap.get(aliasKey);
          if (prevResolvedKey) completedTripCache.delete(prevResolvedKey);
          completedAliasMap.delete(aliasKey);
        }

        const resolvedCacheKey = completedAliasMap.get(aliasKey);
        const cachedEntry = resolvedCacheKey ? completedTripCache.get(resolvedCacheKey) : null;

        if (cachedEntry) {
          if (process.env.NODE_ENV === "development") {
            console.info(
              `[GPS Window] vehicle=${vehicleNo || rowGpsImei} source="${cachedEntry.tripWindow.endSource} (cached)" start=${startIso} end=${cachedEntry.tripWindow.end?.toISOString?.() || ""}`
            );
          }
          setErrorMsg("");
          setLoading(false);
          setStreamStatus("idle");
          setTrackingHistory(cachedEntry.trackingHistory);
          setTripWindow(cachedEntry.tripWindow);
          setHistorySummary(cachedEntry.apiSummary);
          pointsRef.current = cachedEntry.points;
          if (displayLodsRef) displayLodsRef.current = cachedEntry.displayLods;
          displayPointsRef.current = cachedEntry.displayLods.medium;
          setReplayLookup(cachedEntry.replayLookup);
          setPoints(cachedEntry.points);
          hasFittedInitialBoundsRef.current = false;
          callbacksRef.current.onResetPlaybackForLoad?.();
          callbacksRef.current.onResetTruckAnimation?.();
          if (mapRef.current && mapReadyRef.current && cachedEntry.points.length > 0) {
            const endIdx = Math.max(0, cachedEntry.points.length - 1);
            callbacksRef.current.syncRouteLayers(
              mapRef.current,
              cachedEntry.points,
              cachedEntry.displayLods.medium,
              endIdx,
              true
            );
            callbacksRef.current.updateMarkersDirect(mapRef.current, cachedEntry.points, endIdx, 0);
          }
          callbacksRef.current.onCompletedHistoryLoaded?.(
            cachedEntry.points,
            cachedEntry.replayLookup
          );
          return;
        }

        setLoading(true);
        setErrorMsg("");
        setPoints([]);
        setReplayLookup(EMPTY_REPLAY_LOOKUP);
        setHistorySummary(null);
        setTrackingHistory([]);
        pointsRef.current = [];
        displayPointsRef.current = [];
        if (displayLodsRef) displayLodsRef.current = EMPTY_DISPLAY_LODS;
        setStreamStatus("idle");
        hasFittedInitialBoundsRef.current = false;
        callbacksRef.current.onResetPlaybackForLoad?.();
        callbacksRef.current.onResetTruckAnimation?.();

        let sharedPromise = inflightCompletedMap.get(aliasKey);
        if (!sharedPromise) {
          sharedPromise = (async () => {
            const fourDaysEndDate = new Date(
              startDate.getTime() + FALLBACK_COMPLETED_WINDOW_MS
            );
            const initialEndDate = hintEndDate || fourDaysEndDate;
            const hintStartMs = startDate.getTime();
            const isHintStartBeforeStorage = hintStartMs < GPS_TELEMETRY_START_MS;
            const skipInitialGpsFetch = initialEndDate.getTime() <= GPS_TELEMETRY_START_MS;
            const effectiveInitialStartIso = isHintStartBeforeStorage
              ? GPS_TELEMETRY_START_DATE_ISO
              : startIso;
            const initialEndIso = initialEndDate.toISOString();

            // Run /tracking-history and /gps/history in parallel unless the whole window predates 20 Nov 2026
            const [histResult, gpsResult] = await Promise.allSettled([
              axios.get(`${process.env.REACT_APP_API_STRING}/transport/tracking-history`, {
                params: {
                  ...(row?.container_id && { containerId: row.container_id }),
                  ...(row?.container_number && { containerNumber: row.container_number }),
                  ...(row?.tr_no && { trNo: row.tr_no }),
                },
                headers,
                timeout: TRACKING_HISTORY_TIMEOUT_MS,
              }),
              skipInitialGpsFetch
                ? Promise.resolve(null)
                : axios.get(`${process.env.REACT_APP_API_STRING}/transport/gps/history`, {
                    params: {
                      ...(vehicleNo && { vehicleNo }),
                      ...(rowGpsImei && { imei: rowGpsImei }),
                      start: effectiveInitialStartIso,
                      end: initialEndIso,
                      compact: "1",
                    },
                    headers,
                    timeout: REQUEST_TIMEOUT_MS,
                  }),
            ]);

            let histList = [];
            let histSucceeded = false;
            let loadedDate = null;
            let offloadDate = null;
            if (
              histResult.status === "fulfilled" &&
              histResult.value.data?.success &&
              Array.isArray(histResult.value.data.data)
            ) {
              histSucceeded = true;
              histList = histResult.value.data.data;
              loadedDate = extractLoadedStartDate(histList) || rowLoadedHint;
              offloadDate = extractOffloadedEndDate(histList);
            } else {
              loadedDate = rowLoadedHint;
            }

            let gpsRes = null;
            if (gpsResult.status === "fulfilled") {
              gpsRes = gpsResult.value;
            } else {
              throw gpsResult.reason;
            }

            const finalStartDate = loadedDate || lrFallbackDate;
            const finalStartMs = finalStartDate.getTime();
            const finalStartIso = finalStartDate.toISOString();
            const finalStartSource = loadedDate ? "1-Loaded" : "LR date (1-Loaded missing)";
            const isStartBeforeStorageStart = finalStartMs < GPS_TELEMETRY_START_MS;
            const effectiveFinalStartIso = isStartBeforeStorageStart
              ? GPS_TELEMETRY_START_DATE_ISO
              : finalStartIso;

            const finalEndDate =
              offloadDate || new Date(finalStartMs + FALLBACK_COMPLETED_WINDOW_MS);
            const finalEndMs = finalEndDate.getTime();
            const finalEndSource = offloadDate
              ? "6-Offloaded"
              : loadedDate
                ? "1-Loaded + 4 days (6-Offloaded missing)"
                : "LR date + 4 days (6-Offloaded missing)";

            let payload = gpsRes?.data?.data || {};
            let apiSummary = payload.summary || null;
            let initialPoints = cleanPointsSequence(payload.route || [], null, {
              minMs: hintStartMs,
              maxMs: initialEndDate.getTime(),
            });

            if (finalEndMs <= GPS_TELEMETRY_START_MS) {
              initialPoints = [];
              apiSummary = null;
            } else {
              const fetchedEndMs = initialEndDate.getTime();
              const needsExactRefetch =
                skipInitialGpsFetch ||
                Math.abs(finalStartMs - hintStartMs) > 60 * 1000 ||
                finalEndMs - fetchedEndMs > 60 * 1000 ||
                fetchedEndMs - finalEndMs > 5 * 60 * 1000;

              if (needsExactRefetch) {
                const exactRes = await axios.get(
                  `${process.env.REACT_APP_API_STRING}/transport/gps/history`,
                  {
                    params: {
                      ...(vehicleNo && { vehicleNo }),
                      ...(rowGpsImei && { imei: rowGpsImei }),
                      start: effectiveFinalStartIso,
                      end: finalEndDate.toISOString(),
                      compact: "1",
                    },
                    headers,
                    timeout: REQUEST_TIMEOUT_MS,
                  }
                );
                payload = exactRes.data?.data || {};
                apiSummary = payload.summary || null;
                initialPoints = cleanPointsSequence(payload.route || [], null, {
                  minMs: finalStartMs,
                  maxMs: finalEndMs,
                });
              } else {
                initialPoints = initialPoints.filter(
                  (p) => p._tMs >= finalStartMs && p._tMs <= finalEndMs
                );
              }
            }

            const beforeTelemetryStart =
              finalEndMs <= GPS_TELEMETRY_START_MS ||
              (isStartBeforeStorageStart && initialPoints.length === 0);

            if (process.env.NODE_ENV === "development") {
              const hintMatched = Boolean(
                hintEndDate &&
                  offloadDate &&
                  Math.abs(hintEndDate.getTime() - offloadDate.getTime()) <= 60000
              );
              console.info(
                `[GPS Window] vehicle=${vehicleNo || rowGpsImei} startSource="${finalStartSource}" endSource="${finalEndSource}" hintMatchedOffload=${hintMatched} beforeTelemetryStart=${beforeTelemetryStart} start=${finalStartIso} end=${finalEndDate.toISOString()}`
              );
            }

            const finalEndIso = finalEndDate.toISOString();
            const canonicalKey = `${trackKey}|${finalStartIso}|${finalEndIso}`;
            const resultEntry = deepFreeze({
              trackingHistory: histList,
              tripWindow: {
                start: finalStartDate,
                end: finalEndDate,
                startSource: finalStartSource,
                endSource: finalEndSource,
                beforeTelemetryStart,
              },
              apiSummary,
              points: initialPoints,
              displayLods: buildDisplayLods(initialPoints),
              replayLookup: buildReplayLookup(initialPoints),
            });

            if (initialPoints.length > 0 || (beforeTelemetryStart && histSucceeded)) {
              setBoundedCache(completedTripCache, canonicalKey, resultEntry);
              completedAliasMap.set(aliasKey, canonicalKey);
            }
            return resultEntry;
          })().finally(() => {
            inflightCompletedMap.delete(aliasKey);
          });

          inflightCompletedMap.set(aliasKey, sharedPromise);
        }

        try {
          const entry = await sharedPromise;
          if (cancelled) return;

          setTrackingHistory(entry.trackingHistory);
          setTripWindow(entry.tripWindow);
          setHistorySummary(entry.apiSummary);
          pointsRef.current = entry.points;
          if (displayLodsRef) displayLodsRef.current = entry.displayLods;
          displayPointsRef.current = entry.displayLods.medium;
          setReplayLookup(entry.replayLookup);
          setPoints(entry.points);
          if (mapRef.current && mapReadyRef.current && entry.points.length > 0) {
            const endIdx = Math.max(0, entry.points.length - 1);
            callbacksRef.current.syncRouteLayers(
              mapRef.current,
              entry.points,
              entry.displayLods.medium,
              endIdx,
              true
            );
            callbacksRef.current.updateMarkersDirect(mapRef.current, entry.points, endIdx, 0);
          }
          callbacksRef.current.onCompletedHistoryLoaded?.(entry.points, entry.replayLookup);
          setLoading(false);
        } catch (err) {
          if (cancelled || axios.isCancel?.(err) || err.name === "CanceledError") return;
          const isTimeout = err?.code === "ECONNABORTED" || /timeout/i.test(err?.message || "");
          const msg = isTimeout
            ? "Request timed out after 15s on a slow connection. Tap Retry."
            : err?.response?.data?.message || err?.message || "Failed to load GPS tracking data.";
          setErrorMsg(msg);
          setStreamStatus("error");
          setLoading(false);
        }
        return;
      }

      // Live Mode load
      setLoading(true);
      setErrorMsg("");
      setPoints([]);
      setReplayLookup(EMPTY_REPLAY_LOOKUP);
      setHistorySummary(null);
      setTrackingHistory([]);
      pointsRef.current = [];
      displayPointsRef.current = [];
      if (displayLodsRef) displayLodsRef.current = EMPTY_DISPLAY_LODS;
      liveTrackerRef.current = createIncrementalTracker([], null);
      setLiveSnapshot(EMPTY_LIVE_SNAPSHOT);
      setStreamStatus("connecting");
      hasFittedInitialBoundsRef.current = false;
      callbacksRef.current.onResetPlaybackForLoad?.();
      callbacksRef.current.onResetTruckAnimation?.();

      const endDate = null;
      const endSource = "Live";
      const endIso = new Date().toISOString();
      const hintStartMs = startDate.getTime();
      liveWindowMinMsRef.current = hintStartMs;
      let effectiveLiveStartIso =
        hintStartMs < GPS_TELEMETRY_START_MS ? GPS_TELEMETRY_START_DATE_ISO : startIso;
      setTripWindow({
        start: startDate,
        end: endDate,
        startSource: rowLoadedHint ? "1-Loaded" : "LR date",
        endSource,
        beforeTelemetryStart: false,
      });

      // Run tracking-history & initial live /history in parallel cleanly
      const [histResSettled, gpsHistResSettled] = await Promise.allSettled([
        axios.get(`${process.env.REACT_APP_API_STRING}/transport/tracking-history`, {
          params: {
            ...(row?.container_id && { containerId: row.container_id }),
            ...(row?.container_number && { containerNumber: row.container_number }),
            ...(row?.tr_no && { trNo: row.tr_no }),
          },
          headers,
          timeout: TRACKING_HISTORY_TIMEOUT_MS,
          signal: abortController.signal,
        }),
        axios.get(`${process.env.REACT_APP_API_STRING}/transport/gps/history`, {
          params: {
            ...(vehicleNo && { vehicleNo }),
            ...(rowGpsImei && { imei: rowGpsImei }),
            start: effectiveLiveStartIso,
            end: endIso,
            compact: "1",
          },
          headers,
          timeout: REQUEST_TIMEOUT_MS,
          signal: abortController.signal,
        }),
      ]);

      if (cancelled) return;

      let loadedDate = rowLoadedHint;
      if (
        histResSettled.status === "fulfilled" &&
        histResSettled.value.data?.success &&
        Array.isArray(histResSettled.value.data.data)
      ) {
        setTrackingHistory(histResSettled.value.data.data);
        loadedDate = extractLoadedStartDate(histResSettled.value.data.data) || rowLoadedHint;
      }

      if (gpsHistResSettled.status === "rejected") {
        const err = gpsHistResSettled.reason;
        if (axios.isCancel?.(err) || err.name === "CanceledError") return;
        const isTimeout = err?.code === "ECONNABORTED" || /timeout/i.test(err?.message || "");
        const msg = isTimeout
          ? "Request timed out after 15s on a slow connection. Tap Retry."
          : err?.response?.data?.message || err?.message || "Failed to load GPS tracking data.";
        setErrorMsg(msg);
        setStreamStatus("error");
        setLoading(false);
        return;
      }

      const activeLiveStartDate = loadedDate || lrFallbackDate;
      const activeLiveStartMs = activeLiveStartDate.getTime();
      const activeLiveStartSource = loadedDate ? "1-Loaded" : "LR date (1-Loaded missing)";
      const isStartBeforeStorageStart = activeLiveStartMs < GPS_TELEMETRY_START_MS;
      effectiveLiveStartIso = isStartBeforeStorageStart
        ? GPS_TELEMETRY_START_DATE_ISO
        : activeLiveStartDate.toISOString();
      liveWindowMinMsRef.current = activeLiveStartMs;

      let payload = gpsHistResSettled.value.data?.data || {};
      let apiSummary = payload.summary || null;

      // If /tracking-history revealed 1-Loaded is earlier than LR fallback, re-fetch from 1-Loaded
      if (activeLiveStartMs < hintStartMs - 60 * 1000) {
        const earlierRes = await axios.get(
          `${process.env.REACT_APP_API_STRING}/transport/gps/history`,
          {
            params: {
              ...(vehicleNo && { vehicleNo }),
              ...(rowGpsImei && { imei: rowGpsImei }),
              start: effectiveLiveStartIso,
              end: new Date().toISOString(),
              compact: "1",
            },
            headers,
            timeout: REQUEST_TIMEOUT_MS,
            signal: abortController.signal,
          }
        );
        if (cancelled) return;
        payload = earlierRes.data?.data || {};
        apiSummary = payload.summary || null;
      } else if (activeLiveStartMs > hintStartMs + 60 * 1000) {
        // Initial query began at LR date before 1-Loaded; drop pre-load summary so KPIs reflect 1-Loaded -> Live
        apiSummary = null;
      }

      const initialPoints = cleanPointsSequence(payload.route || [], null, {
        minMs: activeLiveStartMs,
      });
      setTripWindow({
        start: activeLiveStartDate,
        end: endDate,
        startSource: activeLiveStartSource,
        endSource,
        beforeTelemetryStart: isStartBeforeStorageStart && initialPoints.length === 0,
      });
      pointsRef.current = initialPoints;
      displayPointsRef.current = simplifyPointsForDisplay(initialPoints);

      if (initialPoints.length > 0) {
        lastReceivedTimeRef.current = initialPoints[initialPoints.length - 1].time;
      }

      liveTrackerRef.current = createIncrementalTracker(initialPoints, apiSummary);
      setLiveSnapshot(getTrackerSnapshot(liveTrackerRef.current, initialPoints));
      if (mapRef.current && mapReadyRef.current && initialPoints.length > 0) {
        const tipIdx = initialPoints.length - 1;
        callbacksRef.current.syncRouteLayers(
          mapRef.current,
          initialPoints,
          displayPointsRef.current,
          tipIdx,
          true
        );
        callbacksRef.current.updateMarkersDirect(mapRef.current, initialPoints, tipIdx, 0);
      }

      if (initialPoints.length > 0) {
        setLoading(false);
      } else {
        // Wait briefly for initial SSE journey:history/point before showing "No data in this period"
        clearInitialSseSettle();
        initialSseSettleTimer = setTimeout(() => {
          initialSseSettleTimer = null;
          if (!cancelled) {
            setLoading(false);
          }
        }, 2500);
      }

      const connectSseStream = (sinceIso) => {
        if (cancelled || isCompleted) return;
        if (eventSourceRef.current) {
          eventSourceRef.current.close();
          eventSourceRef.current = null;
        }

        const streamParams = new URLSearchParams({ since: sinceIso });
        if (vehicleNo) streamParams.set("vehicleNo", vehicleNo);
        if (rowGpsImei) streamParams.set("imei", rowGpsImei);
        if (token) streamParams.set("token", token);

        const streamUrl = `${process.env.REACT_APP_API_STRING}/transport/gps/stream?${streamParams.toString()}`;
        const es = new EventSource(streamUrl, { withCredentials: true });
        eventSourceRef.current = es;

        es.onopen = () => {
          if (!cancelled) {
            setStreamStatus((prev) => (prev === "live" ? prev : "live"));
          }
        };

        es.addEventListener("journey:history", (event) => {
          if (cancelled) return;
          reconnectAttemptRef.current = 0;
          setStreamStatus((prev) => (prev === "live" ? prev : "live"));
          try {
            const batch = JSON.parse(event.data || "[]");
            if (Array.isArray(batch) && batch.length > 0) {
              pendingSseQueueRef.current.push(...batch);
              scheduleSseFlush();
            } else if (pointsRef.current.length === 0) {
              clearInitialSseSettle();
              setLoading(false);
            }
          } catch (parseErr) {
            console.warn("Failed to parse journey:history payload:", parseErr);
          }
        });

        es.addEventListener("journey:point", (event) => {
          if (cancelled) return;
          reconnectAttemptRef.current = 0;
          setStreamStatus((prev) => (prev === "live" ? prev : "live"));
          try {
            const point = JSON.parse(event.data);
            if (point) {
              pendingSseQueueRef.current.push(point);
              scheduleSseFlush();
            }
          } catch (parseErr) {
            console.warn("Failed to parse journey:point payload:", parseErr);
          }
        });

        es.addEventListener("error", (event) => {
          if (cancelled) return;
          if (event?.data) {
            try {
              const errData = JSON.parse(event.data);
              if (errData?.message) {
                clearInitialSseSettle();
                setErrorMsg(errData.message);
                setStreamStatus("error");
                setLoading(false);
                es.close();
                eventSourceRef.current = null;
                return;
              }
            } catch {
              // ignore non-JSON SSE error
            }
          }

          es.close();
          eventSourceRef.current = null;
          setStreamStatus("reconnecting");
          if (pointsRef.current.length === 0) {
            clearInitialSseSettle();
            setLoading(false);
          }

          const delayMs = Math.min(
            MAX_RECONNECT_BACKOFF_MS,
            1000 * Math.pow(2, reconnectAttemptRef.current)
          );
          reconnectAttemptRef.current += 1;

          reconnectTimerRef.current = setTimeout(() => {
            if (cancelled) return;
            const lastTs = lastReceivedTimeRef.current;
            connectSseStream(lastTs || effectiveLiveStartIso);
          }, delayMs);
        });
      };

      if (!isCompleted && !cancelled) {
        // Stream from exact last history point timestamp; cleanPointsSequence dedupes at the join
        const sinceIso = lastReceivedTimeRef.current || effectiveLiveStartIso;
        connectSseStream(sinceIso);
      }
    };

    loadGpsData();

    return () => {
      cancelled = true;
      abortController.abort();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      closeStream();
    };
  }, [
    open,
    vehicleNo,
    rowGpsImei,
    isCompleted,
    row,
    reloadNonce,
    mapRef,
    mapReadyRef,
    pointsRef,
    displayPointsRef,
    displayLodsRef,
    hasFittedInitialBoundsRef,
  ]);

  return {
    loading,
    errorMsg,
    streamStatus,
    points,
    replayLookup,
    historySummary,
    trackingHistory,
    tripWindow,
    liveSnapshot,
    pingNowMs,
    retryLoad,
  };
}
