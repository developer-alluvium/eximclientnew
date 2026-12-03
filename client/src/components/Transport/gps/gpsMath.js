// Shared GPS tracking constants, geometry helpers, data cleaning, and IST formatters

export const STREET_STYLE = "mapbox://styles/novusha/cmrw2xtge00hf01qxhv06gnnh";
export const DUSK_STYLE = "mapbox://styles/novusha/cmrufice400dv01qz7jnq9hhu";
export const SATELLITE_STYLE = "mapbox://styles/novusha/cmrufhj1h00d201sccaynbzzq";
export const STANDARD_FALLBACK_STYLE = "mapbox://styles/mapbox/streets-v12";

export const REPLAY_SPEEDS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 2, 3, 4, 5, 10];
export const DEFAULT_REPLAY_SPEED = 1;
export const BASE_REPLAY_POINTS_PER_SEC = 4;

const MAP_STYLE_STORAGE_KEY = "gpsModal.mapStyle";
const SELECTABLE_STYLES = [STREET_STYLE, DUSK_STYLE, SATELLITE_STYLE];

/** Read persisted map style preference; defaults to Day (STREET_STYLE). */
export const getStoredMapStyle = () => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const saved = window.localStorage.getItem(MAP_STYLE_STORAGE_KEY);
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

export const TRUCK_MARKER_SVG = `
  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"/>
  </svg>
`;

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
export const simplifyPointsForDisplay = (rawPoints) => {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return [];
  const indexed = rawPoints.map((pt, rawIndex) => ({ ...pt, rawIndex }));
  if (indexed.length <= 80) return indexed;

  const epsilon = indexed.length > 1500 ? 0.00025 : 0.00012;
  return douglasPeucker(indexed, epsilon);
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

/** Filter invalid/null coordinates, sort chronologically, dedupe, and drop GPS jumps (>1km/<5s). */
export const cleanPointsSequence = (incoming, lastAcceptedPt = null) => {
  if (!Array.isArray(incoming) || incoming.length === 0) return [];

  const valid = [];
  for (const pt of incoming) {
    if (!isValidPoint(pt) || !pt.time) continue;
    const tMs = new Date(pt.time).getTime();
    if (isNaN(tMs)) continue;
    valid.push({
      ...pt,
      lat: Number(pt.lat),
      lng: Number(pt.lng),
      _tMs: tMs,
    });
  }

  valid.sort((a, b) => a._tMs - b._tMs);

  const accepted = [];
  let prev = lastAcceptedPt
    ? {
        ...lastAcceptedPt,
        _tMs: lastAcceptedPt._tMs ?? new Date(lastAcceptedPt.time).getTime(),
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

/** Parse flexible LR/offload date strings into Date objects, treating bare IST timestamps reliably. */
export const parseFlexibleDateTime = (rawDate, rawTime) => {
  if (!rawDate && !rawTime) return null;

  if (rawDate instanceof Date && !isNaN(rawDate.getTime())) {
    return rawDate;
  }

  if (rawDate && !rawTime) {
    const direct = new Date(rawDate);
    if (!isNaN(direct.getTime())) return direct;
  }

  const combined = [rawDate, rawTime].filter(Boolean).join(" ").trim();
  if (!combined) return null;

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

  const fallback = new Date(combined);
  return isNaN(fallback.getTime()) ? null : fallback;
};
