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

const extractGooglePlace = (results) => {
  if (!Array.isArray(results) || results.length === 0) return null;
  const comps = results[0].address_components || [];
  let locality = null;
  let district = null;
  for (const c of comps) {
    const types = c.types || [];
    if (!locality && (types.includes("locality") || types.includes("sublocality_level_1"))) {
      locality = c.long_name;
    }
    if (!district && types.includes("administrative_area_level_2")) {
      district = c.long_name;
    }
  }
  if (locality && district && locality.toLowerCase() !== district.toLowerCase()) {
    return `${locality}, ${district}`;
  }
  return locality || district || results[0].formatted_address || null;
};

let googleGeocoderBlocked = false;
let googleDirectionsBlocked = false;

/**
 * Resolves Google Maps Geocoder / Directions with silent fallback to Mapbox v6 or coordinates
 * if sub-APIs are not enabled on the client key.
 */
export function useMapboxPlaces({
  open,
  isCompleted,
  activePoint,
  latestPoint,
  longHalts = [],
  shouldResolveHalts = true,
  visibleHaltLimit = 5,
  goodsDelivery,
  accessToken,
  mapReady = false,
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
      if (lat == null || lng == null) return null;
      const key = roundCoordKey(lat, lng);
      if (reversePlaceCache.has(key)) {
        return reversePlaceCache.get(key);
      }
      if (inflightKeysRef.current.has(key)) return null;

      inflightKeysRef.current.add(key);
      try {
        let place = null;
        if (
          !googleGeocoderBlocked &&
          typeof window !== "undefined" &&
          window.google?.maps?.Geocoder
        ) {
          try {
            const geocoder = new window.google.maps.Geocoder();
            const gRes = await geocoder.geocode({
              location: { lat: Number(lat), lng: Number(lng) },
            });
            place = extractGooglePlace(gRes?.results) || null;
          } catch (gErr) {
            const code = String(gErr?.code || gErr?.message || "");
            if (code.includes("REQUEST_DENIED") || code.includes("OVER_QUERY_LIMIT")) {
              googleGeocoderBlocked = true;
            }
          }
        }

        if (!place && accessToken) {
          const url = `https://api.mapbox.com/search/geocode/v6/reverse?longitude=${encodeURIComponent(
            lng
          )}&latitude=${encodeURIComponent(
            lat
          )}&types=locality,place,district&language=en&access_token=${encodeURIComponent(
            accessToken
          )}`;
          const res = await fetch(url, { signal });
          if (res.ok) {
            const json = await res.json();
            place = extractReadablePlace(json?.features?.[0]) || null;
          }
        }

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
    if (
      !open ||
      !targetPt ||
      targetPt.lat == null ||
      targetPt.lng == null ||
      (!accessToken && !(typeof window !== "undefined" && window.google?.maps?.Geocoder))
    ) {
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
  }, [open, isCompleted, latestPoint, activePoint, accessToken, mapReady, fetchReversePlace]);

  // 2. Reverse geocode only visible long halts lazily with max 2 concurrent requests
  useEffect(() => {
    if (
      !open ||
      !shouldResolveHalts ||
      (!accessToken && !(typeof window !== "undefined" && window.google?.maps?.Geocoder)) ||
      !Array.isArray(longHalts) ||
      longHalts.length === 0
    ) {
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;

    const queue = longHalts
      .slice(0, Math.max(1, visibleHaltLimit))
      .filter((h) => h?.lat != null && h?.lng != null && !reversePlaceCache.has(roundCoordKey(h.lat, h.lng)));

    if (queue.length === 0) return undefined;

    let cursor = 0;
    const worker = async () => {
      while (!cancelled) {
        const idx = cursor++;
        if (idx >= queue.length) break;
        const halt = queue[idx];
        await fetchReversePlace(halt.lat, halt.lng, controller.signal);
      }
    };

    const workers = Array.from({ length: Math.min(2, queue.length) }, () => worker());
    Promise.allSettled(workers);

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [open, shouldResolveHalts, visibleHaltLimit, accessToken, mapReady, longHalts, fetchReversePlace]);

  // 3. Forward geocode goods_delivery destination once (cached)
  useEffect(() => {
    const hasGoogleGeo =
      !googleGeocoderBlocked &&
      typeof window !== "undefined" &&
      Boolean(window.google?.maps?.Geocoder);
    if (!open || !goodsDelivery || (!accessToken && !hasGoogleGeo)) {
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
        let resolved = null;

        if (
          !googleGeocoderBlocked &&
          typeof window !== "undefined" &&
          window.google?.maps?.Geocoder
        ) {
          try {
            const geocoder = new window.google.maps.Geocoder();
            const gRes = await geocoder.geocode({ address: searchQuery, region: "in" });
            const loc = gRes?.results?.[0]?.geometry?.location;
            if (loc) {
              resolved = { lng: Number(loc.lng()), lat: Number(loc.lat()) };
            }
          } catch (gErr) {
            const code = String(gErr?.code || gErr?.message || "");
            if (code.includes("REQUEST_DENIED") || code.includes("OVER_QUERY_LIMIT")) {
              googleGeocoderBlocked = true;
            }
          }
        }

        if (!resolved && accessToken) {
          const url = `https://api.mapbox.com/search/geocode/v6/forward?q=${encodeURIComponent(
            searchQuery
          )}&country=in&limit=1&language=en&access_token=${encodeURIComponent(accessToken)}`;
          const res = await fetch(url, { signal: controller.signal });
          if (res.ok) {
            const json = await res.json();
            const coords = json?.features?.[0]?.geometry?.coordinates;
            if (Array.isArray(coords) && coords.length === 2) {
              resolved = { lng: Number(coords[0]), lat: Number(coords[1]) };
            }
          }
        }

        if (resolved) {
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
  }, [open, goodsDelivery, accessToken, mapReady]);

  // 4. Remaining road distance via Google Directions / Mapbox fallback
  useEffect(() => {
    const hasGoogleDir =
      !googleDirectionsBlocked &&
      typeof window !== "undefined" &&
      Boolean(window.google?.maps?.DirectionsService);
    if (
      !open ||
      isCompleted ||
      !latestPoint ||
      latestPoint.lat == null ||
      latestPoint.lng == null ||
      !destCoords ||
      (!accessToken && !hasGoogleDir)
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
        let km = null;
        if (
          !googleDirectionsBlocked &&
          typeof window !== "undefined" &&
          window.google?.maps?.DirectionsService
        ) {
          try {
            const svc = new window.google.maps.DirectionsService();
            const dRes = await svc.route({
              origin: { lat: Number(latestPoint.lat), lng: Number(latestPoint.lng) },
              destination: { lat: Number(destCoords.lat), lng: Number(destCoords.lng) },
              travelMode: window.google.maps.TravelMode.DRIVING,
            });
            const meters = dRes?.routes?.[0]?.legs?.[0]?.distance?.value;
            if (meters != null && Number.isFinite(Number(meters))) {
              km = Number((Number(meters) / 1000).toFixed(1));
            }
          } catch (gErr) {
            const code = String(gErr?.code || gErr?.message || "");
            if (code.includes("REQUEST_DENIED") || code.includes("OVER_QUERY_LIMIT")) {
              googleDirectionsBlocked = true;
            }
          }
        }

        if (km == null && accessToken) {
          const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${latestPoint.lng},${latestPoint.lat};${destCoords.lng},${destCoords.lat}?overview=false&access_token=${encodeURIComponent(
            accessToken
          )}`;
          const res = await fetch(url, { signal: controller.signal });
          if (res.ok) {
            const json = await res.json();
            const distMeters = json?.routes?.[0]?.distance;
            if (distMeters != null && Number.isFinite(Number(distMeters))) {
              km = Number((Number(distMeters) / 1000).toFixed(1));
            }
          }
        }

        if (km != null) {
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
  }, [open, isCompleted, latestPoint, destCoords, accessToken, mapReady]);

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
