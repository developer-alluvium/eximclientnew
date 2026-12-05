import axios from "axios";

const IMEI_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const ROLLOVER_POSITIVE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const ROLLOVER_NEGATIVE_TTL_MS = 3 * 60 * 1000; // 3 minutes
export const GPS_WEEK_ROLLOVER_MS = 1024 * 7 * 24 * 60 * 60 * 1000; // 10-bit GPS week rollover (+7168 days)
const FUTURE_ROLLOVER_THRESHOLD_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;
const MIN_VALID_GPS_MS = Date.UTC(2020, 0, 1);

const imeiCache = new Map();
const imeiRolloverCache = new Map();

/**
 * Fix 10-bit GPS week rollover (+1024 weeks, e.g. year 2046 when wall clock is 2026).
 */
export const normalizeGpsTimestampIso = (rawTime, nowMs = Date.now()) => {
  if (!rawTime) return rawTime;
  const tMs = new Date(rawTime).getTime();
  if (!Number.isFinite(tMs)) return rawTime;

  if (tMs > nowMs + FUTURE_ROLLOVER_THRESHOLD_MS) {
    const shiftedMs = tMs - GPS_WEEK_ROLLOVER_MS;
    if (shiftedMs <= nowMs + MAX_CLOCK_SKEW_MS && shiftedMs >= MIN_VALID_GPS_MS) {
      return new Date(shiftedMs).toISOString();
    }
  }
  return rawTime;
};

const normalizeAndFilterHistoryData = (data, minMs, maxMs, nowMs = Date.now()) => {
  if (!data || typeof data !== "object") return { normalized: data, hadRollover: false };

  let hadRollover = false;
  const rawRoute = Array.isArray(data.route) ? data.route : [];
  const filteredRoute = [];

  for (const pt of rawRoute) {
    if (!pt || !pt.time) continue;
    const rawMs = new Date(pt.time).getTime();
    if (!Number.isFinite(rawMs)) continue;

    const normalizedTime = normalizeGpsTimestampIso(pt.time, nowMs);
    const tMs = normalizedTime === pt.time ? rawMs : new Date(normalizedTime).getTime();
    if (normalizedTime !== pt.time) hadRollover = true;

    // Reject unfixable future timestamps or points outside requested trip window
    if (tMs > nowMs + MAX_CLOCK_SKEW_MS) continue;
    if (Number.isFinite(minMs) && tMs < minMs) continue;
    if (Number.isFinite(maxMs) && tMs > maxMs) continue;

    filteredRoute.push(
      normalizedTime === pt.time ? pt : { ...pt, time: normalizedTime }
    );
  }

  let normalizedSummary = data.summary || null;
  if (normalizedSummary && typeof normalizedSummary === "object") {
    const normStart = normalizedSummary.startTime
      ? normalizeGpsTimestampIso(normalizedSummary.startTime, nowMs)
      : normalizedSummary.startTime;
    const normEnd = normalizedSummary.endTime
      ? normalizeGpsTimestampIso(normalizedSummary.endTime, nowMs)
      : normalizedSummary.endTime;
    if (
      normStart !== normalizedSummary.startTime ||
      normEnd !== normalizedSummary.endTime
    ) {
      hadRollover = true;
      normalizedSummary = {
        ...normalizedSummary,
        startTime: normStart,
        endTime: normEnd,
      };
    }
  }

  return {
    normalized: {
      ...data,
      route: filteredRoute,
      summary: filteredRoute.length > 0 ? normalizedSummary : null,
    },
    hadRollover,
  };
};

/**
 * Normalize vehicle registration number for consistent lookups.
 */
export const normalizeVehicleNo = (vehicleNo) => {
  if (!vehicleNo) return "";
  return String(vehicleNo).toUpperCase().replace(/[^A-Z0-9]/g, "");
};

/**
 * Read and validate Fleet Vision configuration from environment variables.
 */
export const getFleetVisionConfig = () => {
  const rawBaseUrl = (process.env.FLEET_VISION_API_BASE_URL || "").trim();
  const apiKey = (process.env.FLEET_VISION_API_KEY || "").trim();

  if (
    !rawBaseUrl ||
    rawBaseUrl.includes("<YOUR_FLEET_VISION_DOMAIN>") ||
    !/^https?:\/\//i.test(rawBaseUrl)
  ) {
    const err = new Error(
      "Fleet Vision API base URL is not configured. Please set FLEET_VISION_API_BASE_URL in server/.env."
    );
    err.statusCode = 503;
    throw err;
  }

  if (!apiKey) {
    const err = new Error(
      "Fleet Vision API key is not configured. Please set FLEET_VISION_API_KEY in server/.env."
    );
    err.statusCode = 503;
    throw err;
  }

  return {
    baseUrl: rawBaseUrl.replace(/\/+$/, ""),
    apiKey,
  };
};

/**
 * Resolve a vehicle's 15-digit GPS tracker IMEI from its plate number.
 */
export const resolveVehicleImei = async (vehicleNo) => {
  const cleanPlate = normalizeVehicleNo(vehicleNo);
  if (!cleanPlate) {
    const err = new Error("Valid vehicle number is required");
    err.statusCode = 400;
    throw err;
  }

  const cached = imeiCache.get(cleanPlate);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const { baseUrl, apiKey } = getFleetVisionConfig();

  const response = await axios.get(`${baseUrl}/api/v1/vehicles`, {
    params: { search: cleanPlate },
    headers: { "x-api-key": apiKey },
    timeout: 12000,
    validateStatus: () => true,
  });

  if (response.status >= 400) {
    const err = new Error(
      response.data?.error ||
        response.data?.message ||
        `Fleet Vision vehicle lookup failed (${response.status})`
    );
    err.statusCode = response.status;
    throw err;
  }

  const vehicles = Array.isArray(response.data?.vehicles)
    ? response.data.vehicles
    : Array.isArray(response.data?.data)
      ? response.data.data
      : [];

  // Prefer an exact normalized plate match that has a device IMEI
  const matchedVehicle =
    vehicles.find((v) => {
      const candidate = normalizeVehicleNo(
        v.plateNumber || v.registrationNumber || v.vehicleNo || v.name || ""
      );
      return candidate === cleanPlate && v?.device?.imei;
    }) || vehicles.find((v) => Boolean(v?.device?.imei));

  if (!matchedVehicle?.device?.imei) {
    const err = new Error(
      `No GPS device (IMEI) found for vehicle ${cleanPlate}`
    );
    err.statusCode = 404;
    throw err;
  }

  const result = {
    imei: String(matchedVehicle.device.imei).trim(),
    vehicle: {
      id: matchedVehicle.id || matchedVehicle._id || null,
      plateNumber:
        matchedVehicle.plateNumber ||
        matchedVehicle.registrationNumber ||
        cleanPlate,
      name: matchedVehicle.name || null,
    },
  };

  imeiCache.set(cleanPlate, {
    data: result,
    expiresAt: Date.now() + IMEI_CACHE_TTL_MS,
  });

  return result;
};

/**
 * Fetch historical journey route & analytics from Fleet Vision API 2.
 * Handles hardware GPS 1024-week forward rollover (e.g. 2046 -> 2026) and filters strictly to [start, end].
 */
export const fetchVehicleHistory = async ({ imei, start, end }) => {
  const { baseUrl, apiKey } = getFleetVisionConfig();
  const nowMs = Date.now();
  const startMs = start ? new Date(start).getTime() : NaN;
  const endMs = end ? new Date(end).getTime() : NaN;
  const effectiveEndMs = Number.isFinite(endMs) ? Math.min(endMs, nowMs + MAX_CLOCK_SKEW_MS) : nowMs;

  const queryHistoryWindow = async (qStart, qEnd) => {
    const params = { imei };
    if (qStart) params.start = qStart;
    if (qEnd) params.end = qEnd;

    const response = await axios.get(`${baseUrl}/api/v1/history`, {
      params,
      headers: { "x-api-key": apiKey },
      timeout: 25000,
      validateStatus: () => true,
    });

    if (response.status >= 400) {
      const err = new Error(
        response.data?.error ||
          response.data?.message ||
          `Fleet Vision history request failed (${response.status})`
      );
      err.statusCode = response.status;
      throw err;
    }

    return response.data;
  };

  const canCheckRollover =
    Number.isFinite(startMs) &&
    startMs < nowMs + MAX_CLOCK_SKEW_MS &&
    effectiveEndMs >= MIN_VALID_GPS_MS;

  const cachedRollover = imeiRolloverCache.get(imei);
  const hasFreshRolloverCache = Boolean(cachedRollover && cachedRollover.expiresAt > nowMs);

  // Known +1024-week rollover device: query shifted window directly
  if (hasFreshRolloverCache && cachedRollover.hasRollover && canCheckRollover) {
    const shiftedStart = new Date(startMs + GPS_WEEK_ROLLOVER_MS).toISOString();
    const shiftedEnd = new Date(effectiveEndMs + GPS_WEEK_ROLLOVER_MS).toISOString();
    const shiftedRaw = await queryHistoryWindow(shiftedStart, shiftedEnd);
    const { normalized } = normalizeAndFilterHistoryData(shiftedRaw, startMs, effectiveEndMs, nowMs);
    return normalized;
  }

  const rawData = await queryHistoryWindow(start, end);
  const { normalized, hadRollover } = normalizeAndFilterHistoryData(
    rawData,
    startMs,
    effectiveEndMs,
    nowMs
  );

  if (hadRollover) {
    imeiRolloverCache.set(imei, {
      hasRollover: true,
      expiresAt: nowMs + ROLLOVER_POSITIVE_TTL_MS,
    });
    return normalized;
  }

  if (
    Array.isArray(normalized?.route) &&
    normalized.route.length === 0 &&
    canCheckRollover &&
    !hasFreshRolloverCache
  ) {
    const shiftedStart = new Date(startMs + GPS_WEEK_ROLLOVER_MS).toISOString();
    const shiftedEnd = new Date(effectiveEndMs + GPS_WEEK_ROLLOVER_MS).toISOString();
    try {
      const shiftedRaw = await queryHistoryWindow(shiftedStart, shiftedEnd);
      const { normalized: shiftedNorm, hadRollover: shiftedHadRollover } =
        normalizeAndFilterHistoryData(shiftedRaw, startMs, effectiveEndMs, nowMs);
      if (Array.isArray(shiftedNorm?.route) && shiftedNorm.route.length > 0 && shiftedHadRollover) {
        imeiRolloverCache.set(imei, {
          hasRollover: true,
          expiresAt: nowMs + ROLLOVER_POSITIVE_TTL_MS,
        });
        return shiftedNorm;
      }
      imeiRolloverCache.set(imei, {
        hasRollover: false,
        expiresAt: nowMs + ROLLOVER_NEGATIVE_TTL_MS,
      });
    } catch {
      // Do not fail primary empty history if shifted probe fails
    }
  }

  return normalized;
};

/**
 * Open an SSE stream to Fleet Vision API 1 (/api/v1/stream/journey).
 */
export const openVehicleLiveStream = async ({ imei, since, signal }) => {
  const { baseUrl, apiKey } = getFleetVisionConfig();
  const nowMs = Date.now();

  const params = { imei };
  if (since) {
    let effectiveSince = since;
    const cachedRollover = imeiRolloverCache.get(imei);
    if (cachedRollover?.hasRollover && cachedRollover.expiresAt > nowMs) {
      const sinceMs = new Date(since).getTime();
      if (Number.isFinite(sinceMs) && sinceMs < nowMs + FUTURE_ROLLOVER_THRESHOLD_MS) {
        effectiveSince = new Date(sinceMs + GPS_WEEK_ROLLOVER_MS).toISOString();
      }
    }
    params.since = effectiveSince;
  }

  const response = await axios.get(`${baseUrl}/api/v1/stream/journey`, {
    params,
    headers: {
      "x-api-key": apiKey,
      Accept: "text/event-stream",
    },
    responseType: "stream",
    timeout: 0, // Keep SSE stream open indefinitely
    signal,
    validateStatus: () => true,
  });

  if (response.status >= 400) {
    // Read error body from stream if non-200
    let errorBody = "";
    try {
      for await (const chunk of response.data) {
        errorBody += chunk.toString("utf8");
        if (errorBody.length > 1024) break;
      }
    } catch {
      // ignore stream read error
    }

    let parsedMessage = `Fleet Vision stream failed (${response.status})`;
    try {
      const json = JSON.parse(errorBody);
      if (json?.error || json?.message) {
        parsedMessage = json.error || json.message;
      }
    } catch {
      if (errorBody) parsedMessage = errorBody;
    }

    const err = new Error(parsedMessage);
    err.statusCode = response.status;
    throw err;
  }

  return response.data;
};
