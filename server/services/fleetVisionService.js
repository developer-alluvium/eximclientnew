import axios from "axios";

const IMEI_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const imeiCache = new Map();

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
 */
export const fetchVehicleHistory = async ({ imei, start, end }) => {
  const { baseUrl, apiKey } = getFleetVisionConfig();

  const params = { imei };
  if (start) params.start = start;
  if (end) params.end = end;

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

/**
 * Open an SSE stream to Fleet Vision API 1 (/api/v1/stream/journey).
 */
export const openVehicleLiveStream = async ({ imei, since, signal }) => {
  const { baseUrl, apiKey } = getFleetVisionConfig();

  const params = { imei };
  if (since) params.since = since;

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
