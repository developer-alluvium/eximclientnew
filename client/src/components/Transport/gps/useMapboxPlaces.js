import { useState, useEffect, useRef, useCallback } from "react";
import { STOP_SPEED_THRESHOLD_KMH, haversineKm } from "./gpsMath";
import { GPS_STRINGS } from "./gpsStrings";

// In-memory session caches only (Mapbox standard Geocoding TOS prohibits persistent DB/localStorage storage)
const reversePlaceCache = new Map();
const forwardDestCache = new Map();
const directionsCache = new Map();

const roundCoordKey = (lat, lng) => `${Number(lat).toFixed(3)},${Number(lng).toFixed(3)}`;

const extractReadablePlace = (feature) => {
  if (!feature) return null;
  const props = feature.properties || {};
  const ctx = props.context || {};

  const locality =
    ctx.locality?.name ||
    ctx.neighborhood?.name ||
    ctx.place?.name ||
    props.name ||
    null;
  const district = ctx.district?.name || ctx.region?.name || null;

  if (locality && district && locality.toLowerCase() !== district.toLowerCase()) {
    return `${locality}, ${district}`;
  }
  return locality || district || props.place_formatted || null;
};

/**
 * Resolves Mapbox v6 reverse geocoding for current truck position (throttled to >=500m move
 * or new stop + max 1/min), long halts (cached once per 3-decimal coordinate), forward geocoding
 * for goods_delivery, and Mapbox Directions remaining road distance (divided by truck's avg speed).
 */
export function useMapboxPlaces({
  open,
  isCompleted,
  activePoint,
  latestPoint,
  longHalts = [],
  goodsDelivery,
  accessToken,
}) {
  const [cacheTick, setCacheTick] = useState(0);
  const [destCoords, setDestCoords] = useState(null);
  const [destLookupFailed, setDestLookupFailed] = useState(false);
  const [remainingRoadKm, setRemainingRoadKm] = useState(null);

  const lastPosGeoRef = useRef({ lat: null, lng: null, calledAtMs: 0, wasStopped: false });
  const lastDirRef = useRef({ lat: null, lng: null, calledAtMs: 0 });
  const inflightKeysRef = useRef(new Set());

  const fetchReversePlace = useCallback(
    async (lat, lng, signal) => {
      if (lat == null || lng == null || !accessToken) return null;
      const key = roundCoordKey(lat, lng);
      if (reversePlaceCache.has(key)) {
        return reversePlaceCache.get(key);
      }
      if (inflightKeysRef.current.has(key)) return null;

      inflightKeysRef.current.add(key);
      try {
        const url = `https://api.mapbox.com/search/geocode/v6/reverse?longitude=${encodeURIComponent(
          lng
        )}&latitude=${encodeURIComponent(
          lat
        )}&types=locality,place,district&language=en&access_token=${encodeURIComponent(accessToken)}`;
        const res = await fetch(url, { signal });
        if (!res.ok) throw new Error(`Reverse geocode ${res.status}`);
        const json = await res.json();
        const place = extractReadablePlace(json?.features?.[0]) || null;
        if (place) {
          reversePlaceCache.set(key, place);
          setCacheTick((t) => t + 1);
        }
        return place;
      } catch (err) {
        if (err.name !== "AbortError") {
          // Graceful fallback to coordinates in UI; do not cache failure permanently
        }
        return null;
      } finally {
        inflightKeysRef.current.delete(key);
      }
    },
    [accessToken]
  );

  // 1. Reverse geocode current truck position (Live: >500m move or just stopped, <= 1/min; Completed: target point)
  useEffect(() => {
    const targetPt = !isCompleted ? latestPoint : activePoint;
    if (!open || !targetPt || targetPt.lat == null || targetPt.lng == null || !accessToken) {
      return undefined;
    }

    const key = roundCoordKey(targetPt.lat, targetPt.lng);
    if (reversePlaceCache.has(key)) return undefined;

    const nowMs = Date.now();
    const prev = lastPosGeoRef.current;
    const isStoppedNow = Number(targetPt.speed ?? 0) <= STOP_SPEED_THRESHOLD_KMH;
    const distMovedKm =
      prev.lat != null && prev.lng != null
        ? haversineKm({ lat: prev.lat, lng: prev.lng }, { lat: targetPt.lat, lng: targetPt.lng })
        : Infinity;

    const minIntervalElapsed = nowMs - prev.calledAtMs >= 60 * 1000;
    const firstLookup = prev.calledAtMs === 0;
    const justStopped = isStoppedNow && !prev.wasStopped;
    const movedOver500m = distMovedKm > 0.5;

    if (!firstLookup && !(minIntervalElapsed && (movedOver500m || justStopped))) {
      return undefined;
    }

    const controller = new AbortController();
    lastPosGeoRef.current = {
      lat: targetPt.lat,
      lng: targetPt.lng,
      calledAtMs: nowMs,
      wasStopped: isStoppedNow,
    };
    fetchReversePlace(targetPt.lat, targetPt.lng, controller.signal);

    return () => controller.abort();
  }, [open, isCompleted, latestPoint, activePoint, accessToken, fetchReversePlace]);

  // 2. Reverse geocode long halts (>=15m), once per unique 3-decimal coordinate (capped cleanly)
  useEffect(() => {
    if (!open || !accessToken || !Array.isArray(longHalts) || longHalts.length === 0) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;

    const resolveHalts = async () => {
      for (const halt of longHalts.slice(0, 12)) {
        if (cancelled) break;
        if (halt?.lat == null || halt?.lng == null) continue;
        const key = roundCoordKey(halt.lat, halt.lng);
        if (reversePlaceCache.has(key)) continue;
        await fetchReversePlace(halt.lat, halt.lng, controller.signal);
      }
    };
    resolveHalts();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, accessToken, longHalts, fetchReversePlace]);

  // 3. Forward geocode goods_delivery destination once (cached)
  useEffect(() => {
    if (!open || !goodsDelivery || !accessToken) {
      setDestCoords(null);
      setDestLookupFailed(false);
      return undefined;
    }

    const q = String(goodsDelivery).trim();
    if (!q || ["na", "n/a", "null", "undefined", "destination"].includes(q.toLowerCase())) {
      setDestCoords(null);
      setDestLookupFailed(true);
      return undefined;
    }

    const cacheKey = q.toLowerCase();
    if (forwardDestCache.has(cacheKey)) {
      const cached = forwardDestCache.get(cacheKey);
      setDestCoords(cached);
      setDestLookupFailed(!cached);
      return undefined;
    }

    const controller = new AbortController();
    const run = async () => {
      try {
        const searchQuery = q.toLowerCase().includes("india") ? q : `${q}, Gujarat, India`;
        const url = `https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(
          searchQuery
        )}&country=in&limit=1&language=en&access_token=${encodeURIComponent(accessToken)}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`Forward geocode ${res.status}`);
        const json = await res.json();
        const coords = json?.features?.[0]?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length === 2) {
          const resolved = { lng: Number(coords[0]), lat: Number(coords[1]) };
          forwardDestCache.set(cacheKey, resolved);
          setDestCoords(resolved);
          setDestLookupFailed(false);
        } else {
          forwardDestCache.set(cacheKey, null);
          setDestCoords(null);
          setDestLookupFailed(true);
        }
      } catch (err) {
        if (err.name !== "AbortError") {
          setDestCoords(null);
          setDestLookupFailed(true);
        }
      }
    };
    run();

    return () => controller.abort();
  }, [open, goodsDelivery, accessToken]);

  // 4. Remaining road distance via Mapbox Directions (Live mode when destination coordinates known; >=2km move or >=2m cooldown)
  useEffect(() => {
    if (
      !open ||
      isCompleted ||
      !latestPoint ||
      latestPoint.lat == null ||
      latestPoint.lng == null ||
      !destCoords ||
      !accessToken
    ) {
      if (isCompleted) setRemainingRoadKm(null);
      return undefined;
    }

    const dirKey = `${roundCoordKey(latestPoint.lat, latestPoint.lng)}->${roundCoordKey(
      destCoords.lat,
      destCoords.lng
    )}`;
    if (directionsCache.has(dirKey)) {
      setRemainingRoadKm(directionsCache.get(dirKey));
      return undefined;
    }

    const nowMs = Date.now();
    const prev = lastDirRef.current;
    const movedKm =
      prev.lat != null && prev.lng != null
        ? haversineKm({ lat: prev.lat, lng: prev.lng }, { lat: latestPoint.lat, lng: latestPoint.lng })
        : Infinity;

    if (prev.calledAtMs > 0 && nowMs - prev.calledAtMs < 2 * 60 * 1000 && movedKm < 2) {
      return undefined;
    }

    const controller = new AbortController();
    lastDirRef.current = { lat: latestPoint.lat, lng: latestPoint.lng, calledAtMs: nowMs };

    const run = async () => {
      try {
        const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${latestPoint.lng},${latestPoint.lat};${destCoords.lng},${destCoords.lat}?overview=false&access_token=${encodeURIComponent(
          accessToken
        )}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`Directions ${res.status}`);
        const json = await res.json();
        const distMeters = json?.routes?.[0]?.distance;
        if (distMeters != null && Number.isFinite(Number(distMeters))) {
          const km = Number((Number(distMeters) / 1000).toFixed(1));
          directionsCache.set(dirKey, km);
          setRemainingRoadKm(km);
        }
      } catch (err) {
        if (err.name !== "AbortError") {
          // Non-fatal; ETA/progress bar hides cleanly
        }
      }
    };
    run();

    return () => controller.abort();
  }, [open, isCompleted, latestPoint, destCoords, accessToken]);

  const getPlaceLabel = useCallback(
    (lat, lng, withNearPrefix = false) => {
      if (lat == null || lng == null) return "";
      const cached = reversePlaceCache.get(roundCoordKey(lat, lng));
      if (cached) {
        return withNearPrefix ? GPS_STRINGS.geo.nearPrefix(cached) : cached;
      }
      return GPS_STRINGS.geo.fallbackCoord(lat, lng);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheTick]
  );

  const hasPlaceName = useCallback(
    (lat, lng) => {
      if (lat == null || lng == null) return false;
      return reversePlaceCache.has(roundCoordKey(lat, lng));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cacheTick]
  );

  return {
    getPlaceLabel,
    hasPlaceName,
    destCoords,
    destLookupFailed,
    remainingRoadKm,
  };
}
