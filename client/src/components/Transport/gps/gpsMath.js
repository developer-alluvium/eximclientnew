// Shared GPS tracking constants, geometry helpers, data cleaning, and IST formatters

export const STREET_STYLE = "day";
export const DUSK_STYLE = "dusk";
export const SATELLITE_STYLE = "satellite";
export const STANDARD_FALLBACK_STYLE = "day";

export const REPLAY_SPEEDS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 3, 4, 5, 10];
export const DEFAULT_REPLAY_SPEED = 0.1;
export const BASE_REPLAY_POINTS_PER_SEC = 4;

const MAP_STYLE_STORAGE_KEY = "gpsModal.mapStyleV3";
const SELECTABLE_STYLES = [STREET_STYLE, DUSK_STYLE, SATELLITE_STYLE];
const LEGACY_STYLE_MAP = {
  "mapbox://styles/novusha/cmrw2xtge00hf01qxhv06gnnh": STREET_STYLE,
  "mapbox://styles/novusha/cmrufice400dv01qz7jnq9hhu": DUSK_STYLE,
  "mapbox://styles/novusha/cmrufhj1h00d201sccaynbzzq": SATELLITE_STYLE,
  "mapbox://styles/mapbox/streets-v12": STREET_STYLE,
};

/** Read persisted map style preference; defaults to Day (STREET_STYLE). */
export const getStoredMapStyle = () => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(MAP_STYLE_STORAGE_KEY);
      if (saved && LEGACY_STYLE_MAP[saved]) {
        return LEGACY_STYLE_MAP[saved];
      }
      if (saved && SELECTABLE_STYLES.includes(saved)) {
        return saved;
      }
    }
  } catch {
    // Ignore storage read errors (private mode / sandbox)
  }
  return STREET_STYLE;
};

/** Persist selected map style preference cleanly. */
export const saveMapStyle = (style) => {
  try {
    if (
      typeof window !== "undefined" &&
      window.localStorage &&
      SELECTABLE_STYLES.includes(style)
    ) {
      window.localStorage.setItem(MAP_STYLE_STORAGE_KEY, style);
    }
  } catch {
    // Ignore storage write errors
  }
};

// Fleet Vision telemetry thresholds
export const OVERSPEED_LIMIT_KMH = 65;
export const STOP_SPEED_THRESHOLD_KMH = 2;
export const STOP_MIN_DURATION_MINUTES = 2;
export const CLIENT_LONG_HALT_MIN_MINUTES = 15;
export const ETA_STOP_HIDE_MINUTES = 30;
export const MAX_PLAUSIBLE_JUMP_KM = 1;
export const MAX_PLAUSIBLE_JUMP_SECONDS = 5;
export const STALE_NO_SIGNAL_MS = 5 * 60 * 1000;
export const STALE_OFFLINE_MS = 15 * 60 * 1000;
export const MAX_RECONNECT_BACKOFF_MS = 30000;

export const IST_TIMEZONE = "Asia/Kolkata";
export const GPS_TELEMETRY_START_DATE_ISO = "2026-11-20T00:00:00+05:30";
export const GPS_TELEMETRY_START_MS = new Date(GPS_TELEMETRY_START_DATE_ISO).getTime();
export const GPS_WEEK_ROLLOVER_MS = 1024 * 7 * 24 * 60 * 60 * 1000; // 10-bit GPS week rollover (+7168 days)
const FUTURE_ROLLOVER_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
const MIN_VALID_GPS_MS = Date.UTC(2020, 0, 1);

/**
 * Normalize GPS device timestamps affected by 10-bit GPS week rollover (+1024 weeks -> ~year 2046).
 * Returns `{ time, tMs, isFutureBeyondSkew }`.
 */
export const normalizeGpsTimestampMs = (rawTime, nowMs = Date.now()) => {
  if (!rawTime) return { time: rawTime, tMs: NaN, isFutureBeyondSkew: false };
  const rawMs = new Date(rawTime).getTime();
  if (!Number.isFinite(rawMs)) {
    return { time: rawTime, tMs: NaN, isFutureBeyondSkew: false };
  }

  if (rawMs > nowMs + FUTURE_ROLLOVER_THRESHOLD_MS) {
    const shiftedMs = rawMs - GPS_WEEK_ROLLOVER_MS;
    if (shiftedMs <= nowMs + MAX_CLOCK_SKEW_MS && shiftedMs >= MIN_VALID_GPS_MS) {
      return {
        time: new Date(shiftedMs).toISOString(),
        tMs: shiftedMs,
        isFutureBeyondSkew: false,
      };
    }
  }

  return {
    time: rawTime,
    tMs: rawMs,
    isFutureBeyondSkew: rawMs > nowMs + MAX_CLOCK_SKEW_MS,
  };
};

export const HEADING_MIN_SPAN_KM = 0.018;
export const HEADING_MIN_MOVE_KM = 0.015;
export const HEADING_MIN_SPEED_KMH = 3;
export const HEADING_GLITCH_DEG = 150;

export const ROUTE_ARROW_IMAGE_ID = "gps-route-arrow";

/** Register directional white chevron sprite on a Mapbox instance for line symbol placement. */
export const registerRouteArrowImage = (map) => {
  if (!map || map.hasImage(ROUTE_ARROW_IMAGE_ID)) return;
  const size = 20;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, size, size);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(6, 4);
  ctx.lineTo(14, 10);
  ctx.lineTo(6, 16);
  ctx.strokeStyle = "rgba(15, 23, 42, 0.55)";
  ctx.lineWidth = 4.2;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(6, 4);
  ctx.lineTo(14, 10);
  ctx.lineTo(6, 16);
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  const imgData = ctx.getImageData(0, 0, size, size);
  map.addImage(ROUTE_ARROW_IMAGE_ID, imgData, { pixelRatio: 2 });
};

/** Map speed (km/h) to route segment stroke color. */
export const getSpeedColor = (speed) => {
  if (speed == null || isNaN(speed)) return "#10b981";
  const s = Number(speed);
  if (s <= STOP_SPEED_THRESHOLD_KMH) return "#ef4444";
  if (s < 20) return "#f59e0b";
  return "#10b981";
};

/** Haversine distance in kilometers between two { lat, lng } coordinates. */
export const haversineKm = (a, b) => {
  if (!a || !b) return 0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const perpendicularDistanceDeg = (pt, lineStart, lineEnd) => {
  const dx = lineEnd.lng - lineStart.lng;
  const dy = lineEnd.lat - lineStart.lat;
  if (dx === 0 && dy === 0) {
    return Math.hypot(pt.lng - lineStart.lng, pt.lat - lineStart.lat);
  }
  const num = Math.abs(
    dy * pt.lng - dx * pt.lat + lineEnd.lng * lineStart.lat - lineEnd.lat * lineStart.lng
  );
  return num / Math.hypot(dx, dy);
};

const douglasPeucker = (pts, epsilon) => {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let index = 0;
  const end = pts.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpendicularDistanceDeg(pts[i], pts[0], pts[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = douglasPeucker(pts.slice(0, index + 1), epsilon);
    const right = douglasPeucker(pts.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [pts[0], pts[end]];
};

/** Simplify GPS points for map rendering while preserving rawIndex for accurate syncing. */
export const simplifyPointsForDisplay = (rawPoints, epsilonOverride = null) => {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return [];
  const indexed = new Array(rawPoints.length);
  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    indexed[i] =
      pt.rawIndex != null
        ? pt
        : { lat: pt.lat, lng: pt.lng, speed: pt.speed, time: pt.time, rawIndex: i };
  }
  if (indexed.length <= 80) return indexed;

  const epsilon =
    epsilonOverride ?? (indexed.length > 1500 ? 0.00025 : 0.00012);
  return douglasPeucker(indexed, epsilon);
};

/**
 * Select LOD tier ("coarse" | "medium" | "fine") from current map zoom with +/-0.3 hysteresis
 * so pinches near tier boundaries (9.0 and 12.5) never flicker LODs.
 */
export const getLodTierForZoom = (zoom, currentTier = "medium") => {
  if (!Number.isFinite(zoom)) return currentTier || "medium";
  if (currentTier === "coarse") {
    if (zoom >= 12.8) return "fine";
    if (zoom >= 9.3) return "medium";
    return "coarse";
  }
  if (currentTier === "fine") {
    if (zoom <= 8.7) return "coarse";
    if (zoom <= 12.2) return "medium";
    return "fine";
  }
  if (zoom <= 8.7) return "coarse";
  if (zoom >= 12.8) return "fine";
  return "medium";
};

const buildLodMeta = (lodPts) => {
  const n = lodPts?.length || 0;
  if (n === 0) {
    return { points: [], rawIndices: new Int32Array(0), cumDistKm: new Float64Array(0), totalDistKm: 0 };
  }
  const rawIndices = new Int32Array(n);
  const cumDistKm = new Float64Array(n);
  rawIndices[0] = lodPts[0].rawIndex ?? 0;
  cumDistKm[0] = 0;
  let total = 0;
  for (let i = 1; i < n; i++) {
    rawIndices[i] = lodPts[i].rawIndex ?? i;
    total += haversineKm(lodPts[i - 1], lodPts[i]);
    cumDistKm[i] = total;
  }
  return { points: lodPts, rawIndices, cumDistKm, totalDistKm: total };
};

/**
 * Compute 3 zoom-aware Douglas-Peucker display LOD tiers once per trip (cascaded for O(n) speed),
 * along with per-LOD geometric cumulative distances so `line-trim-offset` matches truck position 1:1.
 */
export const buildDisplayLods = (rawPoints) => {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    const emptyMeta = buildLodMeta([]);
    return { coarse: [], medium: [], fine: [], meta: { coarse: emptyMeta, medium: emptyMeta, fine: emptyMeta } };
  }
  const fine = simplifyPointsForDisplay(rawPoints, 0.00004);
  if (fine.length <= 80) {
    const sharedMeta = buildLodMeta(fine);
    return { coarse: fine, medium: fine, fine, meta: { coarse: sharedMeta, medium: sharedMeta, fine: sharedMeta } };
  }
  const medium = douglasPeucker(fine, 0.00025);
  const coarse = douglasPeucker(medium, 0.0012);
  return {
    coarse,
    medium,
    fine,
    meta: {
      coarse: buildLodMeta(coarse),
      medium: buildLodMeta(medium),
      fine: buildLodMeta(fine),
    },
  };
};

/**
 * Compute exact [0..1] progress along the currently active LOD polyline so `line-trim-offset`
 * ends directly underneath the interpolated truck marker at 0%, 100%, mid-play, scrub, and zoom/style changes.
 */
export const computeLodProgressRatio = (lodMeta, rawPoints, floorIdx, ceilIdx = floorIdx, frac = 0) => {
  const rawLen = rawPoints?.length || 0;
  if (rawLen <= 1) return 1;
  if (floorIdx <= 0 && frac <= 0) return 0;
  if (floorIdx >= rawLen - 1) return 1;

  const pts = lodMeta?.points;
  const rawIndices = lodMeta?.rawIndices;
  const cumDistKm = lodMeta?.cumDistKm;
  const totalDistKm = lodMeta?.totalDistKm || 0;

  if (!pts || pts.length < 2 || !rawIndices || !cumDistKm || totalDistKm <= 0) {
    return Math.min(1, Math.max(0, (floorIdx + frac) / (rawLen - 1)));
  }

  const j = binarySearchTimeIndex(rawIndices, floorIdx);
  if (j >= pts.length - 1) return 1;

  const p1 = rawPoints[floorIdx];
  const p2 = rawPoints[Math.min(rawLen - 1, ceilIdx)];
  const interpLng = p1.lng + (p2.lng - p1.lng) * frac;
  const interpLat = p1.lat + (p2.lat - p1.lat) * frac;

  const a = pts[j];
  const b = pts[j + 1];
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const lenSq = dx * dx + dy * dy;
  const tSeg =
    lenSq > 1e-14
      ? Math.min(1, Math.max(0, ((interpLng - a.lng) * dx + (interpLat - a.lat) * dy) / lenSq))
      : 0;

  const d0 = cumDistKm[j];
  const d1 = cumDistKm[j + 1];
  return Math.min(1, Math.max(0, (d0 + (d1 - d0) * tSeg) / totalDistKm));
};

/**
 * Single O(n) precomputation of cumulative distance, cumulative real time, and
 * halt-capped replay timeline arrays (`Float64Array`) for O(log n) binary-search replay.
 */
export const buildReplayLookup = (rawPoints) => {
  const n = Array.isArray(rawPoints) ? rawPoints.length : 0;
  if (n === 0) {
    return {
      timeMs: new Float64Array(0),
      cumTimeMs: new Float64Array(0),
      replayTimeMs: new Float64Array(0),
      cumDistKm: new Float64Array(0),
      totalTimeMs: 0,
      totalReplayMs: 0,
      totalDistKm: 0,
    };
  }

  const timeMs = new Float64Array(n);
  const cumTimeMs = new Float64Array(n);
  const replayTimeMs = new Float64Array(n);
  const cumDistKm = new Float64Array(n);

  const t0 = rawPoints[0]._tMs ?? new Date(rawPoints[0].time).getTime();
  timeMs[0] = t0;
  cumTimeMs[0] = 0;
  replayTimeMs[0] = 0;
  cumDistKm[0] = 0;

  let prevReplayMs = 0;
  let totalDist = 0;

  for (let i = 1; i < n; i++) {
    const prev = rawPoints[i - 1];
    const cur = rawPoints[i];
    const curMs = cur._tMs ?? new Date(cur.time).getTime();
    const prevMs = timeMs[i - 1];
    const dtMs = Math.max(0, curMs - prevMs);

    timeMs[i] = curMs;
    cumTimeMs[i] = Math.max(cumTimeMs[i - 1], curMs - t0);

    // Cap multi-hour halts to max 20s in virtual replay clock while preserving normal pacing
    const stepReplay = dtMs <= 0 ? 500 : Math.min(20000, dtMs);
    prevReplayMs += stepReplay;
    replayTimeMs[i] = prevReplayMs;

    totalDist += haversineKm(prev, cur);
    cumDistKm[i] = totalDist;
  }

  return {
    timeMs,
    cumTimeMs,
    replayTimeMs,
    cumDistKm,
    totalTimeMs: cumTimeMs[n - 1],
    totalReplayMs: replayTimeMs[n - 1],
    totalDistKm: cumDistKm[n - 1],
  };
};

/**
 * O(log n) binary search on monotonic numeric array returning floor index `floorIdx` in [0, arr.length - 1].
 */
export const binarySearchTimeIndex = (arr, targetVal) => {
  const n = arr?.length || 0;
  if (n <= 1) return 0;
  if (targetVal <= arr[0]) return 0;
  if (targetVal >= arr[n - 1]) return n - 1;

  let lo = 0;
  let hi = n - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = arr[mid];
    if (v === targetVal) return mid;
    if (v < targetVal) lo = mid + 1;
    else hi = mid - 1;
  }
  return Math.max(0, lo - 1);
};

/**
 * Build static Mapbox `line-gradient` expression over `["line-progress"]` once for an LOD route.
 * Accepts either a `lodMeta` object (`{ points, cumDistKm, totalDistKm }`) or raw args.
 */
export const buildCompletedLineGradientExpr = (lodOrPts, cumDistKmArg, totalDistKmArg) => {
  const isMeta = lodOrPts && !Array.isArray(lodOrPts) && Array.isArray(lodOrPts.points);
  const lodPoints = isMeta ? lodOrPts.points : lodOrPts;
  const cumDistKm = isMeta ? lodOrPts.cumDistKm : cumDistKmArg;
  const totalDistKm = isMeta ? lodOrPts.totalDistKm : totalDistKmArg;

  if (!Array.isArray(lodPoints) || lodPoints.length < 2 || !cumDistKm || totalDistKm <= 0) {
    return null;
  }

  const rawStops = [];
  let prevColor = getSpeedColor(lodPoints[1]?.speed ?? lodPoints[0]?.speed);
  rawStops.push([0, prevColor]);

  for (let i = 1; i < lodPoints.length; i++) {
    const pt = lodPoints[i];
    const c = getSpeedColor(pt?.speed ?? lodPoints[i - 1]?.speed);
    if (c !== prevColor) {
      const idx = isMeta ? i : (pt.rawIndex ?? i);
      const t = Math.min(0.9999, Math.max(0.0001, (cumDistKm[idx] ?? 0) / totalDistKm));
      rawStops.push([t, c]);
      prevColor = c;
    }
  }

  if (rawStops.length <= 1) return null;

  // Downsample excessive color stops (>90) to keep GPU expression lightweight while honoring strictly increasing keys
  let sampled = rawStops;
  if (rawStops.length > 90) {
    const stride = Math.ceil(rawStops.length / 90);
    sampled = rawStops.filter((_, idx) => idx === 0 || idx % stride === 0);
  }

  const expr = ["interpolate", ["linear"], ["line-progress"]];
  let lastT = -1;
  for (const [tVal, col] of sampled) {
    const safeT = tVal <= lastT ? lastT + 1e-5 : tVal;
    if (safeT >= 1) break;
    expr.push(Number(safeT.toFixed(6)), col);
    lastT = safeT;
  }

  const lastColor = rawStops[rawStops.length - 1][1];
  if (lastT < 1) {
    expr.push(1, lastColor);
  }
  return expr.length >= 6 ? expr : null;
};

/** Group contiguous points of equal speed tier into GeoJSON LineString features. */
export const buildSpeedColoredFeatures = (pts) => {
  if (!pts || pts.length < 2) {
    return { type: "FeatureCollection", features: [] };
  }

  const features = [];
  let currentColor = getSpeedColor(pts[1]?.speed ?? pts[0]?.speed);
  let currentCoords = [
    [pts[0].lng, pts[0].lat],
    [pts[1].lng, pts[1].lat],
  ];

  for (let i = 2; i < pts.length; i++) {
    const segColor = getSpeedColor(pts[i]?.speed ?? pts[i - 1]?.speed);
    const coord = [pts[i].lng, pts[i].lat];
    if (segColor === currentColor) {
      currentCoords.push(coord);
    } else {
      features.push({
        type: "Feature",
        properties: { color: currentColor },
        geometry: { type: "LineString", coordinates: currentCoords },
      });
      currentColor = segColor;
      currentCoords = [[pts[i - 1].lng, pts[i - 1].lat], coord];
    }
  }

  features.push({
    type: "Feature",
    properties: { color: currentColor },
    geometry: { type: "LineString", coordinates: currentCoords },
  });

  return { type: "FeatureCollection", features };
};

/** Signed shortest angular difference in (-180, 180] from `fromDeg` to `toDeg`. */
export const shortestAngleDiffDeg = (fromDeg, toDeg) =>
  (((Number(toDeg) - Number(fromDeg) + 540) % 360) - 180);

/** Zoom-aware icon scale factor so the truck shrinks gently when zoomed out without vanishing. */
export const getTruckZoomScale = (zoom) => {
  if (!Number.isFinite(zoom)) return 1;
  if (zoom >= 15) return 1.06;
  if (zoom >= 11.5) return 1;
  const t = Math.max(0, Math.min(1, (zoom - 5) / (11.5 - 5)));
  return Number((0.58 + 0.42 * t).toFixed(3));
};

export const createInitialHeadingState = () => ({
  heading: 0,
  hasValidHeading: false,
  anchorPt: null,
  lastIdx: -1,
  pendingFlipBearing: null,
  lastGlitchEvalIdx: -1,
});

const findBackAnchorPoint = (rawPts, idx, targetPt, minSpanKm = HEADING_MIN_SPAN_KM) => {
  const start = Math.min(idx, rawPts.length - 1);
  let fallback15m = null;
  for (let j = start; j >= 0 && start - j <= 40; j--) {
    const candidate = rawPts[j];
    if (!candidate) continue;
    const distKm = haversineKm(candidate, targetPt);
    if (distKm >= minSpanKm) return candidate;
    if (!fallback15m && distKm >= HEADING_MIN_MOVE_KM) {
      fallback15m = candidate;
    }
  }
  return fallback15m;
};

const stepHeadingState = (rawPts, i, prevState, replaySegNextIdx = null, tipCoord = null) => {
  const pt = rawPts[i];
  if (!pt) return prevState;

  const nextPt =
    replaySegNextIdx != null && rawPts[replaySegNextIdx] ? rawPts[replaySegNextIdx] : null;
  const isReplaySegment =
    Boolean(tipCoord && nextPt && haversineKm(pt, nextPt) >= HEADING_MIN_MOVE_KM);

  const curTargetPt = isReplaySegment
    ? nextPt
    : tipCoord
      ? { lng: tipCoord[0], lat: tipCoord[1], speed: nextPt?.speed ?? pt.speed }
      : pt;

  const rawSpeed = isReplaySegment ? nextPt?.speed ?? pt.speed : curTargetPt?.speed;
  const speedKmh =
    rawSpeed != null && rawSpeed !== "" && Number.isFinite(Number(rawSpeed))
      ? Number(rawSpeed)
      : null;

  // Keep previous heading when parked / crawling under ~3 km/h
  if (speedKmh !== null && speedKmh < HEADING_MIN_SPEED_KMH) {
    return { ...prevState, lastIdx: i };
  }

  let candidateBearing = null;
  let commitAnchor = curTargetPt;

  if (isReplaySegment) {
    candidateBearing = computeBearingDeg(pt, nextPt);
    commitAnchor = pt;
  } else {
    // Require at least ~15 m displacement since previous committed heading anchor
    if (
      prevState.hasValidHeading &&
      prevState.anchorPt &&
      haversineKm(prevState.anchorPt, curTargetPt) < HEADING_MIN_MOVE_KM
    ) {
      return { ...prevState, lastIdx: i };
    }
    const backAnchor = findBackAnchorPoint(rawPts, i - 1, curTargetPt, HEADING_MIN_SPAN_KM);
    if (!backAnchor) {
      return { ...prevState, lastIdx: i };
    }
    candidateBearing = computeBearingDeg(backAnchor, curTargetPt);
  }

  if (prevState.hasValidHeading) {
    const absDelta = Math.abs(shortestAngleDiffDeg(prevState.heading, candidateBearing));
    if (absDelta >= HEADING_GLITCH_DEG) {
      if (i === prevState.lastGlitchEvalIdx) {
        return prevState;
      }
      if (
        prevState.pendingFlipBearing != null &&
        Math.abs(shortestAngleDiffDeg(prevState.pendingFlipBearing, candidateBearing)) < 75
      ) {
        return {
          heading: candidateBearing,
          hasValidHeading: true,
          anchorPt: commitAnchor,
          lastIdx: i,
          pendingFlipBearing: null,
          lastGlitchEvalIdx: i,
        };
      }
      return {
        ...prevState,
        lastIdx: i,
        pendingFlipBearing: candidateBearing,
        lastGlitchEvalIdx: i,
      };
    }
  }

  return {
    heading: candidateBearing,
    hasValidHeading: true,
    anchorPt: commitAnchor,
    lastIdx: i,
    pendingFlipBearing: null,
    lastGlitchEvalIdx: i,
  };
};

/**
 * Compute jitter-resistant vehicle heading (degrees, 0=North):
 * - Spans >= 15-18m across prior points
 * - Holds heading when speed < 3 km/h or displacement < 15m
 * - Filters sudden >= 150° GPS spikes unless confirmed on 2 consecutive points
 * - Safely returns hasValidHeading=false (0° north) for 1-point / unmoved trips
 */
export const evaluateStabilizedHeading = (
  rawPts,
  idx,
  prevState = null,
  { tipCoord = null, replaySegNextIdx = null } = {}
) => {
  if (!Array.isArray(rawPts) || rawPts.length === 0) {
    return createInitialHeadingState();
  }

  const safeIdx = Math.min(Math.max(0, idx), rawPts.length - 1);
  if (safeIdx === 0 && !tipCoord) {
    return {
      ...createInitialHeadingState(),
      anchorPt: rawPts[0],
      lastIdx: 0,
    };
  }

  const base = prevState || createInitialHeadingState();
  const isSequential =
    base.hasValidHeading &&
    base.lastIdx >= 0 &&
    safeIdx >= base.lastIdx &&
    safeIdx - base.lastIdx <= 3;

  if (isSequential) {
    let next = base;
    for (let k = base.lastIdx + 1; k < safeIdx; k++) {
      next = stepHeadingState(rawPts, k, next, null, null);
    }
    return stepHeadingState(rawPts, safeIdx, next, replaySegNextIdx, tipCoord);
  }

  // Initial load or scrub/seek: replay up to last 80 points using exact stabilizer rules
  let acc = createInitialHeadingState();
  const scanStart = Math.max(0, safeIdx - 80);
  for (let k = scanStart; k <= safeIdx; k++) {
    const isLast = k === safeIdx;
    acc = stepHeadingState(
      rawPts,
      k,
      acc,
      isLast ? replaySegNextIdx : null,
      isLast ? tipCoord : null
    );
  }

  // If still parked for the whole recent window, look further back for last moving 15m+ segment
  if (!acc.hasValidHeading && scanStart > 0) {
    for (let k = scanStart - 1; k >= 1; k--) {
      const pt = rawPts[k];
      const spd = pt?.speed != null && Number.isFinite(Number(pt.speed)) ? Number(pt.speed) : null;
      if (spd !== null && spd < HEADING_MIN_SPEED_KMH) continue;
      const back = findBackAnchorPoint(rawPts, k - 1, pt, HEADING_MIN_SPAN_KM);
      if (back) {
        return {
          heading: computeBearingDeg(back, pt),
          hasValidHeading: true,
          anchorPt: pt,
          lastIdx: safeIdx,
          pendingFlipBearing: null,
          lastGlitchEvalIdx: safeIdx,
        };
      }
    }
  }

  return acc;
};

/** Geographic clockwise bearing in degrees (0 = North) between two points. */
export const computeBearingDeg = (fromPt, toPt) => {
  if (!fromPt || !toPt) return 0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const toDeg = (rad) => (rad * 180) / Math.PI;
  const lat1 = toRad(fromPt.lat);
  const lat2 = toRad(toPt.lat);
  const dLng = toRad(toPt.lng - fromPt.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
};

/** Validate non-null, finite geographic coordinates (rejects null/undefined/NaN/0,0). */
export const isValidPoint = (p) => {
  if (!p || p.lat == null || p.lng == null || p.lat === "" || p.lng === "") {
    return false;
  }
  const lat = Number(p.lat);
  const lng = Number(p.lng);
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    !(lat === 0 && lng === 0)
  );
};

/**
 * Filter invalid/null/out-of-window/future coordinates, normalize GPS week rollover,
 * sort chronologically, dedupe, and drop GPS jumps (>1km/<5s).
 */
export const cleanPointsSequence = (incoming, lastAcceptedPt = null, windowBounds = null) => {
  if (!Array.isArray(incoming) || incoming.length === 0) return [];

  const nowMs = Date.now();
  const minMs = Number.isFinite(windowBounds?.minMs) ? windowBounds.minMs : null;
  const maxMs = Number.isFinite(windowBounds?.maxMs) ? windowBounds.maxMs : null;
  const rejectUnfixableFuture = windowBounds?.rejectUnfixableFuture !== false;

  const valid = [];
  for (const pt of incoming) {
    if (!isValidPoint(pt) || !pt.time) continue;
    const { time: normTime, tMs, isFutureBeyondSkew } = normalizeGpsTimestampMs(pt.time, nowMs);
    if (!Number.isFinite(tMs)) continue;
    if (rejectUnfixableFuture && isFutureBeyondSkew) continue;
    if (minMs != null && tMs < minMs) continue;
    if (maxMs != null && tMs > maxMs) continue;

    // Strip unused payload fields (e.g. fuelLevelRaw, fuelLevelLiters) to reduce JS heap footprint
    valid.push({
      lat: Number(pt.lat),
      lng: Number(pt.lng),
      speed: pt.speed ?? null,
      ignition: pt.ignition,
      odometer: pt.odometer ?? null,
      time: normTime,
      _tMs: tMs,
    });
  }

  valid.sort((a, b) => a._tMs - b._tMs);

  const accepted = [];
  let prev = lastAcceptedPt
    ? {
        ...lastAcceptedPt,
        _tMs:
          lastAcceptedPt._tMs ??
          normalizeGpsTimestampMs(lastAcceptedPt.time, nowMs).tMs,
      }
    : null;

  for (const pt of valid) {
    if (prev) {
      if (pt._tMs <= prev._tMs) continue;
      const dtSec = (pt._tMs - prev._tMs) / 1000;
      if (
        dtSec < MAX_PLAUSIBLE_JUMP_SECONDS &&
        haversineKm(prev, pt) > MAX_PLAUSIBLE_JUMP_KM
      ) {
        continue;
      }
    }
    accepted.push(pt);
    prev = pt;
  }

  return accepted;
};

/** Format date/time explicitly in IST (Asia/Kolkata). */
export const formatDateTimeDisplay = (val) => {
  if (!val) return "N/A";
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const datePart = d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: IST_TIMEZONE,
  });
  const timePart = d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  });
  return `${datePart}, ${timePart} IST`;
};

/** Format compact HUD date/time in IST (e.g. "24 Nov, 4:14 PM"). */
export const formatShortDateTimeIST = (val) => {
  if (!val) return "N/A";
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return String(val);
  const datePart = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: IST_TIMEZONE,
  });
  const timePart = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  });
  return `${datePart}, ${timePart}`;
};

/** Format full calendar date with year in IST (e.g. "28 Oct 2025"). */
export const formatFullDateIST = (val) => {
  if (!val) return "—";
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: IST_TIMEZONE,
  });
};

/** Plain-language movement/ignition description (short or detailed). */
export const getMotionStateText = (point, detailed = true) => {
  if (!point) return "Awaiting GPS";
  const spd = Number(point.speed ?? 0);
  if (spd > STOP_SPEED_THRESHOLD_KMH) return "Moving";
  if (point.ignition === true) return detailed ? "Idle (engine on)" : "Idle";
  if (point.ignition === false) return detailed ? "Parked (engine off)" : "Parked";
  return "Parked";
};

/** Format compact clock time explicitly in IST (Asia/Kolkata). */
export const formatCompactTime = (val) => {
  if (!val) return "--:--";
  const d = val instanceof Date ? val : new Date(val);
  if (isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  });
};

export const formatDurationMinutes = (mins) => {
  if (mins == null || isNaN(mins)) return "0m";
  const total = Math.max(0, Math.round(mins));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
};

export const formatRelativePing = (isoTime, nowMs = Date.now()) => {
  if (!isoTime) return "just now";
  const diffSec = Math.max(
    0,
    Math.floor((nowMs - new Date(isoTime).getTime()) / 1000)
  );
  if (diffSec < 15) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ${diffMin % 60}m ago`;
};

/** Format IST start–end clock range (e.g. "2:10–3:15 PM" or "11:40 AM–12:15 PM"). */
export const formatTimeRangeIST = (startVal, endVal) => {
  if (!startVal) return "";
  const s = startVal instanceof Date ? startVal : new Date(startVal);
  if (isNaN(s.getTime())) return "";
  const e = endVal ? (endVal instanceof Date ? endVal : new Date(endVal)) : null;

  const opts = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  };
  const sStr = s.toLocaleTimeString("en-US", opts);
  if (!e || isNaN(e.getTime())) return sStr;
  const eStr = e.toLocaleTimeString("en-US", opts);

  const sMer = sStr.slice(-2);
  const eMer = eStr.slice(-2);
  if (sMer === eMer) {
    return `${sStr.slice(0, -3)}–${eStr}`;
  }
  return `${sStr}–${eStr}`;
};

/** Format estimated arrival time in IST ("today ~7:40 PM", "tomorrow ~8:15 AM", or "4 Dec ~7:40 PM"). */
export const formatEtaLabelIST = (etaDate, nowMs = Date.now()) => {
  if (!etaDate) return "";
  const d = etaDate instanceof Date ? etaDate : new Date(etaDate);
  if (isNaN(d.getTime())) return "";

  const now = new Date(nowMs);
  const dayKey = (dt) =>
    dt.toLocaleDateString("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone: IST_TIMEZONE,
    });

  const targetKey = dayKey(d);
  const todayKey = dayKey(now);
  const tomorrowKey = dayKey(new Date(nowMs + 24 * 60 * 60 * 1000));

  const timePart = d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: IST_TIMEZONE,
  });

  if (targetKey === todayKey) return `today ~${timePart}`;
  if (targetKey === tomorrowKey) return `tomorrow ~${timePart}`;

  const datePart = d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: IST_TIMEZONE,
  });
  return `${datePart} ~${timePart}`;
};

export const maskImei = (imei) => {
  if (!imei) return "";
  const s = String(imei).trim();
  if (s.length <= 8) return s;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

/**
 * Detect Fleet Vision device odometer unit scale (meters vs km):
 * Compare delta against totalDistanceKm when >0.2km, else treat readings >= 2,000,000 as meters.
 */
export const getOdometerScaleToKm = (startOdo, endOdo, totalDistanceKm = null) => {
  const s = startOdo != null ? Number(startOdo) : null;
  const e = endOdo != null ? Number(endOdo) : null;

  if (
    s != null &&
    e != null &&
    Number.isFinite(s) &&
    Number.isFinite(e) &&
    totalDistanceKm != null &&
    Number(totalDistanceKm) > 0.2
  ) {
    const delta = Math.abs(e - s);
    if (delta > 0 && delta / Number(totalDistanceKm) >= 200) {
      return 0.001;
    }
  }

  const refVal = e != null && Number.isFinite(e) ? e : s;
  if (refVal != null && Number.isFinite(refVal) && refVal >= 2000000) {
    return 0.001;
  }

  return 1;
};

/** Format scaled odometer reading in km (e.g. "24,107 km"). */
export const formatOdometerKm = (rawOdo, scaleToKm = 1) => {
  if (rawOdo == null || !Number.isFinite(Number(rawOdo))) return null;
  const km = Number(rawOdo) * scaleToKm;
  return `${Math.round(km).toLocaleString("en-IN")} km`;
};

/** Identify stage entries representing "1-Loaded" (never matching "6-Offloaded" / "Unloaded"). */
export const isLoadedStageLabel = (txt) => {
  const s = String(txt || "").trim().toLowerCase();
  if (!s || s.includes("offload") || s.includes("unload")) return false;
  return /\b1\s*[-:]\s*loaded\b/.test(s) || /\bloaded\b/.test(s);
};

/** Return true only once shipment tracking status has reached "1-Loaded" (stage >= 1). */
export const hasReachedLoadedStatus = (row) => {
  if (!row) return false;
  const rawStatus = String(row.tracking_status || "").trim();
  if (!rawStatus) return false;
  const lower = rawStatus.toLowerCase();
  if (
    lower === "not started" ||
    lower === "pending" ||
    lower.startsWith("0-") ||
    lower.includes("unloaded") ||
    lower.includes("empty")
  ) {
    return false;
  }
  const stageMatch = lower.match(/^(\d+)\s*[-:]/);
  if (stageMatch) {
    return parseInt(stageMatch[1], 10) >= 1;
  }
  return (
    lower.includes("loaded") ||
    lower.includes("transit") ||
    lower.includes("dispatched") ||
    lower.includes("offload") ||
    lower.includes("delivered") ||
    lower.includes("completed")
  );
};

/** Extract the earliest or latest valid Date from tracking-history entries matching a predicate. */
export const extractStageDate = (historyList, matcher, pick = "earliest") => {
  if (!Array.isArray(historyList) || historyList.length === 0) return null;
  let chosen = null;
  for (const entry of historyList) {
    if (!entry) continue;
    const label = `${entry.trackingStatusName || ""} ${entry.change || ""}`;
    if (!matcher(label)) continue;
    const dt =
      parseFlexibleDateTime(entry.timestamp) ||
      parseFlexibleDateTime(entry.date, entry.time);
    if (!dt || isNaN(dt.getTime())) continue;
    if (
      !chosen ||
      (pick === "earliest" ? dt.getTime() < chosen.getTime() : dt.getTime() > chosen.getTime())
    ) {
      chosen = dt;
    }
  }
  return chosen;
};

/** Extract the "1-Loaded" start Date from a container's tracking-history array. */
export const extractLoadedStartDate = (historyList) =>
  extractStageDate(historyList, isLoadedStageLabel, "earliest");

/** Extract the "6-Offloaded" end Date from a container's tracking-history array. */
export const extractOffloadedEndDate = (historyList) =>
  extractStageDate(
    historyList,
    (label) => {
      const s = label.toLowerCase();
      return s.includes("6-offloaded") || s.includes("offloaded");
    },
    "latest"
  );

/** Parse flexible LR/offload date strings into Date objects, treating bare IST timestamps reliably. */
export const parseFlexibleDateTime = (rawDate, rawTime) => {
  if (!rawDate && !rawTime) return null;

  if (rawDate instanceof Date && !isNaN(rawDate.getTime())) {
    return rawDate;
  }

  const combined = [rawDate, rawTime].filter(Boolean).join(" ").trim();
  if (!combined) return null;

  // Match DD/MM/YYYY or DD-MM-YYYY before Date() so "04/12/2026" is never misparsed as Apr 12 (MM/DD)
  const dmyMatch = combined.match(
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i
  );
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    let hours = dmyMatch[4] ? parseInt(dmyMatch[4], 10) : 0;
    const minutes = dmyMatch[5] ? parseInt(dmyMatch[5], 10) : 0;
    const seconds = dmyMatch[6] ? parseInt(dmyMatch[6], 10) : 0;
    const meridiem = dmyMatch[7] ? dmyMatch[7].toUpperCase() : null;

    if (meridiem === "PM" && hours < 12) hours += 12;
    if (meridiem === "AM" && hours === 12) hours = 0;

    // Interpret DD/MM/YYYY local calendar strings as IST (+05:30)
    const pad = (n) => String(n).padStart(2, "0");
    const isoIst = `${year}-${pad(month + 1)}-${pad(day)}T${pad(hours)}:${pad(minutes)}:${pad(seconds)}+05:30`;
    const parsed = new Date(isoIst);
    if (!isNaN(parsed.getTime())) return parsed;
  }

  if (rawDate && !rawTime) {
    const direct = new Date(rawDate);
    if (!isNaN(direct.getTime())) return direct;
  }

  const fallback = new Date(combined);
  return isNaN(fallback.getTime()) ? null : fallback;
};

/** Round start-of-play zoom to a clean half-step >= 12.0 to minimize raster/label shimmer. */
export const getCleanPlayZoom = (currentZoom = 12) => {
  const z = Number(currentZoom);
  if (!Number.isFinite(z) || z < 12) return 12;
  return Math.round(z * 2) / 2;
};

/** Gate user-driven map listeners so programmatic transitions never cancel follow or swap LOD mid-play. */
export const shouldHandleUserMapEvent = (e, isProgrammaticMove = false) =>
  Boolean(e && e.originalEvent && !isProgrammaticMove);

/**
 * Compute damped exponential playback camera target + sub-pixel skip + high-zoom pixel snap.
 * Uses real clamped dt (<= 50 ms) and stronger damping at 5x/10x speed.
 */
export const stepPlaybackCamera = ({
  camLng,
  camLat,
  targetLng,
  targetLat,
  dtSec = 0.016,
  speed = 1,
  zoom = 12,
  prefersReducedMotion = false,
  centerLng = null,
  centerLat = null,
  projectFn = null,
  unprojectFn = null,
}) => {
  const dtCam = Math.min(0.05, Math.max(0.001, Number(dtSec) || 0.016));
  const spd = Number(speed) || 1;
  const k = spd >= 5 ? 8.0 : spd >= 3 ? 5.2 : 3.2;
  const alpha = prefersReducedMotion ? 1 : 1 - Math.exp(-dtCam * k);

  let nextCamLng = camLng;
  let nextCamLat = camLat;
  if (nextCamLng == null || nextCamLat == null) {
    nextCamLng = targetLng;
    nextCamLat = targetLat;
  } else {
    nextCamLng += (targetLng - nextCamLng) * alpha;
    nextCamLat += (targetLat - nextCamLat) * alpha;
  }

  let centerToSet = [nextCamLng, nextCamLat];
  let skippedSubPixel = false;

  if (
    typeof projectFn === "function" &&
    centerLng != null &&
    centerLat != null
  ) {
    const pCam = projectFn(centerToSet);
    const pCenter = projectFn([centerLng, centerLat]);
    if (pCam && pCenter) {
      const dx = pCam.x - pCenter.x;
      const dy = pCam.y - pCenter.y;
      const pxDist = Math.hypot(dx, dy);
      if (pxDist < 0.25) {
        skippedSubPixel = true;
        return {
          moved: false,
          nextCamLng,
          nextCamLat,
          centerToSet: null,
          skippedSubPixel,
        };
      }
      if (zoom >= 13 && pxDist < 1.0 && typeof unprojectFn === "function") {
        const snapped = unprojectFn([Math.round(pCam.x), Math.round(pCam.y)]);
        if (snapped && Number.isFinite(snapped.lng) && Number.isFinite(snapped.lat)) {
          centerToSet = [snapped.lng, snapped.lat];
        } else if (Array.isArray(snapped) && snapped.length >= 2) {
          centerToSet = [snapped[0], snapped[1]];
        }
      }
    }
  }

  return {
    moved: true,
    nextCamLng,
    nextCamLat,
    centerToSet,
    skippedSubPixel,
  };
};
