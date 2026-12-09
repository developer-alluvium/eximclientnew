import axios from 'axios';
import mongoose from 'mongoose';
import transportAuthService from '../services/transportAuthService.js';
import {
  resolveVehicleImei,
  fetchVehicleHistory,
  openVehicleLiveStream,
} from '../services/fleetVisionService.js';

/**
 * Get client transport data from external API
 * Proxy to: http://3.108.244.38:9005/api/client-Transport-data
 */
export const getClientTransportData = async (req, res) => {
  try {
    const { ieCodeNo, filter } = req.query;

    if (!ieCodeNo) {
      return res.status(400).json({
        success: false,
        message: "IE Code is required"
      });
    }

    const serviceToken = await transportAuthService.getServiceToken();
    const apiKey = process.env.TRANSPORT_API_KEY || "1234567890";

    const targetBaseUrl = process.env.TRANSPORT_API_BASE_URL || (
      process.env.NODE_ENV === "development"
        ? "http://localhost:9007/api"
        : "https://eximbot.alvision.in/transport/api"
    );

    // Check if demo user
    const isDemo = ieCodeNo === "DEMO100001" || ieCodeNo.toUpperCase().startsWith("DEMO") || (req.user?.email && req.user.email.toLowerCase().includes("demo"));

    // Call external API
    try {
      const response = await axios.get(
        `${targetBaseUrl}/client-Transport-data`, {
        params: {
          ieCodeNo,
          ...(filter && { filter })
        },
        headers: {
          "x-api-key": apiKey,
          ...(serviceToken && { Authorization: `Bearer ${serviceToken}` }),
        },
        timeout: 10000
      });

      // Handle response formats from eximtransport server:
      // eximtransport returns: { success: true, count: N, organisation: {...}, data: [...] }
      // or directly an array: [...]
      const transportList = Array.isArray(response.data)
        ? response.data
        : (Array.isArray(response.data?.data) ? response.data.data : null);

      if (transportList !== null) {
        // Filter out empty "others" records that have no valid document, BE, branch, or container info
        // These standalone entries project null for all customs/shipping fields and clutter the client view
        const { includeOthers } = req.query;
        const validTransportList = (includeOthers === 'true')
          ? transportList
          : transportList.filter((item) => {
            if (!item) return false;
            return Boolean(
              item.document_no ||
              item.be_no ||
              item.branch ||
              item.container_type ||
              item.seal_no ||
              item.shipping_line
            );
          });


        // Enrich with tr_createdAt / lr_generated_at from local prdatas & 1-Loaded timestamp from trackingstatushistories
        for (const item of validTransportList) {
          if (!item.lr_generated_at && item.tr_createdAt) {
            item.lr_generated_at = item.tr_createdAt;
          }
          if (
            !item.loaded_at &&
            /\b1\s*[-:]\s*loaded\b/i.test(String(item.tracking_status || "")) &&
            item.tracking_status_date
          ) {
            item.loaded_at = item.tracking_status_date;
          }
        }

        if (mongoose.connection && mongoose.connection.readyState === 1 && validTransportList.length > 0) {
          try {
            const missingLrGen = validTransportList.some(
              (item) => !item.lr_generated_at && (item.tr_no || item.container_id)
            );
            if (missingLrGen) {
              const trNos = [...new Set(validTransportList.map((i) => i.tr_no).filter(Boolean))];
              const docNos = [...new Set(validTransportList.map((i) => i.document_no).filter(Boolean))];
              const queryOr = [];
              if (trNos.length > 0) queryOr.push({ "containers.tr_no": { $in: trNos } });
              if (docNos.length > 0) queryOr.push({ pr_no: { $in: docNos } }, { document_no: { $in: docNos } });

              if (queryOr.length > 0) {
                const prDocs = await mongoose.connection.db
                  .collection("prdatas")
                  .find(
                    { $or: queryOr, status: { $ne: "Deleted" } },
                    {
                      projection: {
                        "containers._id": 1,
                        "containers.tr_no": 1,
                        "containers.tr_createdAt": 1,
                        "containers.lr_generated_at": 1,
                        "containers.lr_created_at": 1,
                      },
                    }
                  )
                  .toArray();

                const lrTimestampByKey = new Map();
                for (const doc of prDocs) {
                  for (const c of doc.containers || []) {
                    const ts = c.tr_createdAt || c.lr_generated_at || c.lr_created_at;
                    if (!ts) continue;
                    if (c._id) lrTimestampByKey.set(`id:${String(c._id)}`, ts);
                    if (c.tr_no) lrTimestampByKey.set(`tr:${String(c.tr_no).trim()}`, ts);
                  }
                }

                for (const item of validTransportList) {
                  if (!item.lr_generated_at) {
                    const matchedTs =
                      (item.container_id && lrTimestampByKey.get(`id:${String(item.container_id)}`)) ||
                      (item.tr_no && lrTimestampByKey.get(`tr:${String(item.tr_no).trim()}`));
                    if (matchedTs) {
                      item.tr_createdAt = item.tr_createdAt || matchedTs;
                      item.lr_generated_at = matchedTs;
                    }
                  }
                }
              }
            }

            // Enrich loaded_at ("1-Loaded" stage timestamp) from trackingstatushistories
            const missingLoaded = validTransportList.some(
              (item) => !item.loaded_at && (item.container_id || item.container_number || item.tr_no)
            );
            if (missingLoaded) {
              const containerIds = validTransportList
                .map((i) => i.container_id)
                .filter(Boolean);
              const containerObjIds = containerIds
                .filter((id) => mongoose.isValidObjectId(id))
                .map((id) => new mongoose.Types.ObjectId(id));
              const containerStrIds = containerIds.map((id) => String(id));
              const containerNos = [...new Set(validTransportList.map((i) => i.container_number).filter(Boolean))];
              const trNosAll = [...new Set(validTransportList.map((i) => i.tr_no).filter(Boolean))];

              const histOr = [];
              if (containerObjIds.length > 0) histOr.push({ containerId: { $in: containerObjIds } });
              if (containerStrIds.length > 0) histOr.push({ containerId: { $in: containerStrIds } });
              if (containerNos.length > 0) histOr.push({ containerNumber: { $in: containerNos } });
              if (trNosAll.length > 0) histOr.push({ trNo: { $in: trNosAll } });

              if (histOr.length > 0) {
                const histDocs = await mongoose.connection.db
                  .collection("trackingstatushistories")
                  .find(
                    { $or: histOr },
                    { projection: { containerId: 1, containerNumber: 1, trNo: 1, history: 1 } }
                  )
                  .toArray();

                const loadedByKey = new Map();
                const isLoadedHist = (entry) => {
                  const lbl = `${entry?.trackingStatusName || ""} ${entry?.change || ""}`.toLowerCase();
                  if (!lbl || lbl.includes("offload") || lbl.includes("unload")) return false;
                  return /\b1\s*[-:]\s*loaded\b/.test(lbl) || /\bloaded\b/.test(lbl);
                };

                for (const hd of histDocs) {
                  if (!Array.isArray(hd.history)) continue;
                  let earliest = null;
                  for (const h of hd.history) {
                    if (!isLoadedHist(h)) continue;
                    const ts = h.timestamp || (h.date ? `${h.date}${h.time ? " " + h.time : ""}` : null);
                    if (!ts) continue;
                    const ms = new Date(ts).getTime();
                    if (!earliest || (Number.isFinite(ms) && ms < earliest.ms)) {
                      earliest = { ts, ms: Number.isFinite(ms) ? ms : Infinity };
                    }
                  }
                  if (!earliest) continue;
                  if (hd.containerId) loadedByKey.set(`id:${String(hd.containerId)}`, earliest.ts);
                  if (hd.containerNumber) loadedByKey.set(`cn:${String(hd.containerNumber).trim()}`, earliest.ts);
                  if (hd.trNo) loadedByKey.set(`tr:${String(hd.trNo).trim()}`, earliest.ts);
                }

                for (const item of validTransportList) {
                  if (!item.loaded_at) {
                    const matchedLoaded =
                      (item.container_id && loadedByKey.get(`id:${String(item.container_id)}`)) ||
                      (item.container_number && loadedByKey.get(`cn:${String(item.container_number).trim()}`)) ||
                      (item.tr_no && loadedByKey.get(`tr:${String(item.tr_no).trim()}`));
                    if (matchedLoaded) {
                      item.loaded_at = matchedLoaded;
                    }
                  }
                }
              }
            }
          } catch (enrichErr) {
            console.warn("Non-fatal prdatas tr_createdAt enrichment warning:", enrichErr.message);
          }
        }

        return res.status(200).json({
          success: true,
          count: validTransportList.length,
          organisation: response.data?.organisation || null,
          data: validTransportList
        });
      }
    } catch (apiErr) {
      console.warn("External transport API call failed:", apiErr.message);
    }

    // Only return mock demo transport data if it's a demo user
    if (isDemo) {
      const mockTransportData = [
        {
          _id: "demo-tr-001",
          tr_no: "TR/2026/00101",
          lr_no: "LR-99801",
          container_no: "HAMU1769376",
          vehicle_no: "GJ12BW9810",
          driver_name: "Ramesh Patel",
          driver_phone: "9825012345",
          from_location: "Mundra Port CT2",
          to_location: "Sanand Factory Yard 4",
          status: "IN_TRANSIT",
          departure_date: "2026-08-10",
          expected_delivery: "2026-08-12",
          transporter_name: "GUJARAT FREIGHT CARRIERS"
        },
        {
          _id: "demo-tr-002",
          tr_no: "TR/2026/00102",
          lr_no: "LR-99802",
          container_no: "FSCU8889028",
          vehicle_no: "GJ01CZ4410",
          driver_name: "Suresh Kumar",
          driver_phone: "9898054321",
          from_location: "Hazira Port Gate 1",
          to_location: "Khodiyar ICD Yard 2",
          status: "DELIVERED",
          departure_date: "2026-08-08",
          delivery_date: "2026-08-09",
          transporter_name: "SHREE RAM TRANSPORT"
        }
      ];

      return res.status(200).json({
        success: true,
        data: mockTransportData
      });
    }

    // For real users like Bhavya, return empty array when no external transport data is found
    return res.status(200).json({
      success: true,
      data: []
    });

  } catch (error) {
    console.error("Error fetching transport data:", error.message);
    res.status(500).json({
      success: false,
      message: "Failed to fetch transport data",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Proxy to fetch BOE details from external API + merge with local PrData
 * Proxy to: http://localhost:9007/api/eway-bill/boe-extract
 */
export const getBoeExtract = async (req, res) => {
  try {
    const { be_no, be_date } = req.query;
    if (!be_no) {
      return res.status(400).json({
        success: false,
        message: "BE Number is required"
      });
    }

    const serviceToken = await transportAuthService.getServiceToken();
    const apiKey = process.env.TRANSPORT_API_KEY || "1234567890";

    const targetBaseUrl = process.env.TRANSPORT_API_BASE_URL || (
      process.env.NODE_ENV === "development"
        ? "http://localhost:9007/api"
        : "https://eximbot.alvision.in/transport/api"
    );

    // Call external API
    const response = await axios.get(
      `${targetBaseUrl}/eway-bill/boe-extract`, {
      params: { be_no, be_date },
      headers: {
        "x-api-key": apiKey,
        ...(serviceToken && { Authorization: `Bearer ${serviceToken}` }),
      },
      validateStatus: () => true
    });

    // Return data to frontend
    res.status(response.status).json(response.data);

  } catch (error) {
    console.error("Error proxying BOE extract:", error.message);
    res.status(error.response?.status || 500).json(error.response?.data || {
      success: false,
      message: "Failed to fetch BOE extract",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};

/**
 * Get tracking status history for a container
 * Endpoint: /api/transport/tracking-history
 */
export const getTrackingStatusHistory = async (req, res) => {
  try {
    const { containerId, containerNumber, trNo } = req.query;

    if (!containerId && !containerNumber && !trNo) {
      return res.status(400).json({
        success: false,
        message: "containerId, containerNumber, or trNo is required",
      });
    }

    // 1. First, check trackingstatushistories collection in local / connected MongoDB
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      try {
        const orConditions = [];
        if (containerId) {
          if (mongoose.isValidObjectId(containerId)) {
            orConditions.push({ containerId: new mongoose.Types.ObjectId(containerId) });
          }
          orConditions.push({ containerId: String(containerId) });
        }
        if (containerNumber) {
          orConditions.push({ containerNumber: String(containerNumber).trim() });
        }
        if (trNo) {
          orConditions.push({ trNo: String(trNo).trim() });
        }

        const historyDoc = await mongoose.connection.db
          .collection('trackingstatushistories')
          .findOne({ $or: orConditions });

        if (historyDoc && Array.isArray(historyDoc.history)) {
          // Sort newest first
          const sortedHistory = [...historyDoc.history].sort(
            (a, b) => new Date(b.timestamp || b.date || 0) - new Date(a.timestamp || a.date || 0)
          );

          return res.status(200).json({
            success: true,
            message: "Tracking status history retrieved successfully",
            data: sortedHistory,
            containerInfo: {
              containerNumber: historyDoc.containerNumber || containerNumber,
              trNo: historyDoc.trNo || trNo,
              containerId: historyDoc.containerId || containerId,
              currentStatus: historyDoc.currentStatus,
            },
          });
        }
      } catch (dbErr) {
        console.warn("Direct DB lookup in trackingstatushistories failed:", dbErr.message);
      }
    }

    // 2. Fallback: Proxy to external transport API
    const serviceToken = await transportAuthService.getServiceToken();
    const apiKey = process.env.TRANSPORT_API_KEY || "1234567890";
    const targetBaseUrl = process.env.TRANSPORT_API_BASE_URL || (
      process.env.NODE_ENV === "development"
        ? "http://localhost:9007/api"
        : "https://eximbot.alvision.in/transport/api"
    );

    const response = await axios.get(`${targetBaseUrl}/tracking-status-history`, {
      params: {
        ...(containerId && { containerId }),
        ...(containerNumber && { containerNumber }),
        ...(trNo && { trNo }),
      },
      headers: {
        "x-api-key": apiKey,
        ...(serviceToken && { Authorization: `Bearer ${serviceToken}` }),
      },
      timeout: 15000,
      validateStatus: () => true,
    });

    return res.status(response.status).json(response.data);

  } catch (error) {
    console.error("Error fetching tracking status history:", error.message);
    res.status(500).json({
      success: false,
      message: "Failed to fetch tracking status history",
      error: process.env.NODE_ENV === 'development' ? error.message : undefined,
    });
  }
};

/**
 * Search live toll booth checkpoints for a truck from LDB
 * Endpoint: POST /api/transport/truck-tracking/search
 */
export const searchTruckTracking = async (req, res) => {
  try {
    const { vehiclenumber } = req.body;
    if (!vehiclenumber) {
      return res.status(400).json({ success: false, message: "Vehicle number is required" });
    }
    const cleanVehicleNo = vehiclenumber.toUpperCase().replace(/\s+/g, "");

    // 1. Try external transport API if available
    try {
      const apiKey = process.env.TRANSPORT_API_KEY || "1234567890";
      const targetBaseUrl = process.env.TRANSPORT_API_BASE_URL || (
        process.env.NODE_ENV === "development"
          ? "http://localhost:9007/api"
          : "https://eximbot.alvision.in/transport/api"
      );

      const upstreamRes = await axios.post(`${targetBaseUrl}/truck-tracking/search`, {
        vehiclenumber: cleanVehicleNo,
      }, {
        headers: { "x-api-key": apiKey },
        timeout: 12000,
        validateStatus: () => true,
      });

      if (upstreamRes.status === 200 && upstreamRes.data?.success && upstreamRes.data?.data) {
        return res.json(upstreamRes.data);
      }
    } catch (upstreamErr) {
      console.warn("Transport API truck search failed, trying LDB direct:", upstreamErr.message);
    }

    // 2. Direct LDB fallback
    const ldbUrl = "https://ldb.co.in/api/ldbv2/truck/search";
    const ldbRes = await axios.post(ldbUrl, {
      vehiclenumber: cleanVehicleNo,
    }, {
      timeout: 15000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Content-Type": "application/json",
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://ldb.co.in",
        "Referer": `https://ldb.co.in/ldb/trucksearchlog/42/${cleanVehicleNo}`
      }
    });

    if (ldbRes.data && ldbRes.data.status === "OK" && ldbRes.data.responseBody) {
      return res.json({ success: true, data: ldbRes.data.responseBody });
    } else {
      return res.status(404).json({
        success: false,
        message: ldbRes.data?.message || "No tracking details found",
      });
    }
  } catch (error) {
    console.error("Error in truck tracking search:", error.message);
    res.status(500).json({
      success: false,
      message: error.response?.data?.message || error.message || "Failed to fetch truck tracking",
    });
  }
};

/**
 * Get Vahan compliance details for a truck from LDB
 * Endpoint: GET /api/transport/truck-tracking/vahan-details/:vehicleNo
 */
export const getTruckVahanDetails = async (req, res) => {
  try {
    const { vehicleNo } = req.params;
    if (!vehicleNo) {
      return res.status(400).json({ success: false, message: "Vehicle number is required" });
    }
    const cleanVehicleNo = vehicleNo.toUpperCase().replace(/\s+/g, "");

    // 1. Try external transport API if available
    try {
      const apiKey = process.env.TRANSPORT_API_KEY || "1234567890";
      const targetBaseUrl = process.env.TRANSPORT_API_BASE_URL || (
        process.env.NODE_ENV === "development"
          ? "http://localhost:9007/api"
          : "https://eximbot.alvision.in/transport/api"
      );

      const upstreamRes = await axios.get(`${targetBaseUrl}/truck-tracking/vahan-details/${cleanVehicleNo}`, {
        headers: { "x-api-key": apiKey },
        timeout: 12000,
        validateStatus: () => true,
      });

      if (upstreamRes.status === 200 && upstreamRes.data?.success && upstreamRes.data?.data) {
        return res.json(upstreamRes.data);
      }
    } catch (upstreamErr) {
      console.warn("Transport API vahan details failed, trying LDB direct:", upstreamErr.message);
    }

    // 2. Direct LDB fallback
    const ldbUrl = `https://ldb.co.in/api/ldbv2/vahan/get/vahanDetails/${cleanVehicleNo}`;
    const ldbRes = await axios.get(ldbUrl, {
      timeout: 15000,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json"
      }
    });

    if (ldbRes.data && ldbRes.data.statusCode === "SUCCESS" && ldbRes.data.object) {
      return res.json({ success: true, data: ldbRes.data.object });
    } else {
      return res.status(404).json({ success: false, message: "No Vahan details found" });
    }
  } catch (error) {
    console.error("Error in truck vahan details:", error.message);
    res.status(500).json({
      success: false,
      message: error.response?.data?.message || error.message || "Failed to fetch Vahan details",
    });
  }
};

/**
 * Get historical GPS route & trip summary for a vehicle from Fleet Vision
 * Endpoint: GET /api/transport/gps/history?vehicleNo=...&start=...&end=...
 */
export const getVehicleGpsHistory = async (req, res) => {
  try {
    const { vehicleNo, imei: rawImei, start, end, compact } = req.query;

    if (!vehicleNo && !rawImei) {
      return res.status(400).json({
        success: false,
        message: "vehicleNo or imei is required",
      });
    }

    let imei = rawImei ? String(rawImei).trim() : "";
    let vehicleMeta = null;

    if (!imei) {
      const resolved = await resolveVehicleImei(vehicleNo);
      imei = resolved.imei;
      vehicleMeta = resolved.vehicle;
    }

    const historyData = await fetchVehicleHistory({ imei, start, end });

    // Opt-in field trimming (compact=1) preserves response shape for all existing callers
    let responseData = historyData;
    if (compact === "1" && historyData && Array.isArray(historyData.route)) {
      responseData = {
        ...historyData,
        route: historyData.route.map((p) => ({
          lat: p.lat,
          lng: p.lng,
          speed: p.speed,
          ignition: p.ignition,
          odometer: p.odometer,
          time: p.time,
        })),
      };
    }

    // Cache immutable completed windows strictly older than 24 hours
    const endMs = end ? new Date(end).getTime() : NaN;
    if (Number.isFinite(endMs) && endMs < Date.now() - 24 * 60 * 60 * 1000) {
      res.set("Cache-Control", "private, max-age=3600");
    }

    return res.status(200).json({
      success: true,
      vehicle: vehicleMeta,
      data: responseData,
    });
  } catch (error) {
    console.error("Error fetching vehicle GPS history:", error.message);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Failed to fetch vehicle GPS history",
    });
  }
};

/**
 * Stream live GPS updates (SSE) for an ongoing vehicle trip from Fleet Vision
 * Endpoint: GET /api/transport/gps/stream?vehicleNo=...&since=...
 */
export const streamVehicleGpsJourney = async (req, res) => {
  const abortController = new AbortController();
  let upstreamStream = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    abortController.abort();
    if (upstreamStream && typeof upstreamStream.destroy === "function") {
      upstreamStream.destroy();
    }
  };

  req.on("close", cleanup);

  try {
    const { vehicleNo, imei: rawImei, since } = req.query;

    if (!vehicleNo && !rawImei) {
      return res.status(400).json({
        success: false,
        message: "vehicleNo or imei is required",
      });
    }

    const imei = rawImei
      ? String(rawImei).trim()
      : (await resolveVehicleImei(vehicleNo)).imei;

    upstreamStream = await openVehicleLiveStream({
      imei,
      since,
      signal: abortController.signal,
    });

    if (closed) {
      cleanup();
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") {
      res.flushHeaders();
    }

    upstreamStream.on("data", (chunk) => {
      if (!closed && !res.writableEnded) {
        res.write(chunk);
      }
    });

    upstreamStream.on("end", () => {
      if (!closed && !res.writableEnded) {
        res.end();
      }
      cleanup();
    });

    upstreamStream.on("error", (streamErr) => {
      if (!closed) {
        console.warn("Fleet Vision SSE stream error:", streamErr.message);
        if (!res.writableEnded) {
          res.write(`event: error\ndata: ${JSON.stringify({ message: streamErr.message })}\n\n`);
          res.end();
        }
      }
      cleanup();
    });
  } catch (error) {
    cleanup();
    if (!res.headersSent) {
      return res.status(error.statusCode || 500).json({
        success: false,
        message: error.message || "Failed to start GPS live stream",
      });
    }
    if (!res.writableEnded) {
      res.end();
    }
  }
};



