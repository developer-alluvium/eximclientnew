import { useState, useEffect, useRef, useCallback } from "react";
import axios from "axios";
import { getCookie } from "../../../utils/cookies";
import {
  MAX_RECONNECT_BACKOFF_MS,
  cleanPointsSequence,
  parseFlexibleDateTime,
  simplifyPointsForDisplay,
} from "./gpsMath";
import {
  appendPointsToTracker,
  createIncrementalTracker,
  getTrackerSnapshot,
} from "./tripAnalytics";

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

  // Load history + SSE stream (only when a valid IMEI is present)
  useEffect(() => {
    if (!open || !rowGpsImei) {
      if (!rowGpsImei && open) {
        setLoading(false);
        setErrorMsg("");
        setPoints([]);
        setHistorySummary(null);
        setTrackingHistory([]);
        pointsRef.current = [];
        displayPointsRef.current = [];
        liveTrackerRef.current = createIncrementalTracker([], null);
        setLiveSnapshot(EMPTY_LIVE_SNAPSHOT);
        setStreamStatus("idle");
      }
      return undefined;
    }

    let cancelled = false;
    const abortController = new AbortController();

    const closeStream = () => {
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
      const accepted = cleanPointsSequence(queued, lastExisting);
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
      kpiDirtyRef.current = true;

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

      setLoading(true);
      setErrorMsg("");
      setPoints([]);
      setHistorySummary(null);
      setTrackingHistory([]);
      pointsRef.current = [];
      displayPointsRef.current = [];
      liveTrackerRef.current = createIncrementalTracker([], null);
      setLiveSnapshot(EMPTY_LIVE_SNAPSHOT);
      setStreamStatus(isCompleted ? "idle" : "connecting");
      hasFittedInitialBoundsRef.current = false;
      callbacksRef.current.onResetPlaybackForLoad?.();
      callbacksRef.current.onResetTruckAnimation?.();

      const token = getCookie("access_token");
      const headers = token ? { Authorization: `Bearer ${token}` } : {};

      const rawStart =
        row?.lr_generated_at ||
        row?.tr_createdAt ||
        row?.lr_created_at ||
        row?.tr_generated_at ||
        row?.lr_datetime ||
        row?.lr_timestamp ||
        row?.lr_date ||
        row?.document_date ||
        row?.createdAt;
      let startDate = parseFlexibleDateTime(rawStart);
      if (!startDate) {
        startDate = new Date(Date.now() - (isCompleted ? 24 : 6) * 60 * 60 * 1000);
      }
      const startIso = startDate.toISOString();

      let endDate = null;
      let endSource = isCompleted ? "Completed" : "Live";

      try {
        const histRes = await axios.get(
          `${process.env.REACT_APP_API_STRING}/transport/tracking-history`,
          {
            params: {
              ...(row?.container_id && { containerId: row.container_id }),
              ...(row?.container_number && { containerNumber: row.container_number }),
              ...(row?.tr_no && { trNo: row.tr_no }),
            },
            headers,
            signal: abortController.signal,
          }
        );

        if (histRes.data?.success && Array.isArray(histRes.data.data)) {
          setTrackingHistory(histRes.data.data);
          if (isCompleted) {
            const offloadedEntry = histRes.data.data.find((entry) => {
              const label = `${entry.trackingStatusName || ""} ${entry.change || ""}`.toLowerCase();
              return label.includes("6-offloaded") || label.includes("offloaded");
            });

            if (offloadedEntry) {
              const parsedOffload =
                parseFlexibleDateTime(offloadedEntry.timestamp) ||
                parseFlexibleDateTime(offloadedEntry.date, offloadedEntry.time);
              if (parsedOffload) {
                endDate = parsedOffload;
                endSource = "6-Offloaded";
              }
            }
          }
        }
      } catch (histErr) {
        if (axios.isCancel?.(histErr) || histErr.name === "CanceledError") return;
        console.warn("Could not fetch tracking-history:", histErr.message);
      }

      if (isCompleted) {
        if (!endDate && row?.tracking_status_date) {
          const fallbackStatusDate = parseFlexibleDateTime(row.tracking_status_date);
          if (fallbackStatusDate) {
            endDate = fallbackStatusDate;
            endSource = row?.tracking_status || "Tracking Status";
          }
        }

        if (!endDate) {
          endDate = new Date();
        }
      }

      if (cancelled) return;
      const endIso = endDate ? endDate.toISOString() : new Date().toISOString();
      setTripWindow({ start: startDate, end: endDate, endSource });

      // Load /history first (covers completed trips and up to 10k catch-up points for long live trips)
      try {
        const gpsHistRes = await axios.get(
          `${process.env.REACT_APP_API_STRING}/transport/gps/history`,
          {
            params: {
              ...(vehicleNo && { vehicleNo }),
              ...(rowGpsImei && { imei: rowGpsImei }),
              start: startIso,
              end: endIso,
            },
            headers,
            signal: abortController.signal,
          }
        );

        if (cancelled) return;

        const payload = gpsHistRes.data?.data || {};
        const apiSummary = payload.summary || null;
        const initialPoints = cleanPointsSequence(payload.route || [], null);
        pointsRef.current = initialPoints;
        displayPointsRef.current = simplifyPointsForDisplay(initialPoints);

        if (initialPoints.length > 0) {
          lastReceivedTimeRef.current = initialPoints[initialPoints.length - 1].time;
        }

        if (isCompleted) {
          setHistorySummary(apiSummary);
          setPoints(initialPoints);
          callbacksRef.current.onCompletedHistoryLoaded?.(initialPoints);
        } else {
          // Incremental tracker is used in Live mode only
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
        }
      } catch (err) {
        if (cancelled || axios.isCancel?.(err) || err.name === "CanceledError") return;
        const msg =
          err.response?.data?.message || err.message || "Failed to load GPS tracking data.";
        setErrorMsg(msg);
        setStreamStatus("error");
        setLoading(false);
        return;
      }

      setLoading(false);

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
                setErrorMsg(errData.message);
                setStreamStatus("error");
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

          const delayMs = Math.min(
            MAX_RECONNECT_BACKOFF_MS,
            1000 * Math.pow(2, reconnectAttemptRef.current)
          );
          reconnectAttemptRef.current += 1;

          reconnectTimerRef.current = setTimeout(() => {
            if (cancelled) return;
            const lastTs = lastReceivedTimeRef.current;
            connectSseStream(lastTs || startIso);
          }, delayMs);
        });
      };

      if (!isCompleted && !cancelled) {
        // Stream from exact last history point timestamp; cleanPointsSequence dedupes at the join
        const sinceIso = lastReceivedTimeRef.current || startIso;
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
    hasFittedInitialBoundsRef,
  ]);

  return {
    loading,
    errorMsg,
    streamStatus,
    points,
    historySummary,
    trackingHistory,
    tripWindow,
    liveSnapshot,
    pingNowMs,
    retryLoad,
  };
}
