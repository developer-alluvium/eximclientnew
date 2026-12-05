import {
  CLIENT_LONG_HALT_MIN_MINUTES,
  OVERSPEED_LIMIT_KMH,
  STOP_MIN_DURATION_MINUTES,
  STOP_SPEED_THRESHOLD_KMH,
  formatDurationMinutes,
  getOdometerScaleToKm,
} from "./gpsMath";

const EMPTY_ANALYTICS = {
  driveMin: 0,
  idleMin: 0,
  stopMin: 0,
  avgSpeed: 0,
  maxSpeed: 0,
};

const computeStoppedSinceMs = (rawPoints = []) => {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return null;
  const last = rawPoints[rawPoints.length - 1];
  if (Number(last?.speed ?? 0) > STOP_SPEED_THRESHOLD_KMH) return null;

  let sinceTime = last.time;
  for (let i = rawPoints.length - 2; i >= 0; i--) {
    const pt = rawPoints[i];
    if (Number(pt?.speed ?? 0) <= STOP_SPEED_THRESHOLD_KMH) {
      sinceTime = pt.time;
    } else {
      break;
    }
  }
  const ms = new Date(sinceTime).getTime();
  return isNaN(ms) ? null : ms;
};

const partitionEvents = (events = []) => {
  const longHalts = [];
  const shortStops = [];
  let overspeedCount = 0;

  for (const evt of events) {
    if (evt.type === "stop") {
      if ((evt.durationMin || 0) >= CLIENT_LONG_HALT_MIN_MINUTES) {
        longHalts.push(evt);
      } else {
        shortStops.push(evt);
      }
    } else if (evt.type === "overspeed") {
      overspeedCount += 1;
    }
  }

  return { longHalts, shortStops, overspeedCount };
};

const classifyStopDuration = (state, durationMs, ignition) => {
  // Match Fleet Vision API:
  // Idle = speed <= 2 with ignition ON; Stop = speed <= 2 with ignition OFF
  if (ignition === true) {
    state.idleMs += durationMs;
  } else {
    state.stopMs += durationMs;
  }
};

/** Extract stop (>=2m) and over-speed (>=65 km/h) events chronologically (newest first) from raw points. */
export const extractTripEvents = (rawPoints = []) => {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return [];

  const events = [];
  let stopStartPt = null;
  let overspeedEpisode = null;

  for (let i = 0; i < rawPoints.length; i++) {
    const pt = rawPoints[i];
    const spd = Number(pt.speed ?? 0);

    if (spd <= STOP_SPEED_THRESHOLD_KMH) {
      if (!stopStartPt) stopStartPt = pt;
    } else if (stopStartPt) {
      const prevPt = rawPoints[i - 1];
      const durMin = Math.round(
        (new Date(prevPt.time).getTime() - new Date(stopStartPt.time).getTime()) / 60000
      );
      if (durMin >= STOP_MIN_DURATION_MINUTES) {
        events.push({
          id: `stop-${stopStartPt.time}-${i}`,
          type: "stop",
          durationMin: durMin,
          title: `Stopped (${formatDurationMinutes(durMin)})`,
          time: stopStartPt.time,
          endTime: prevPt.time,
          lat: stopStartPt.lat,
          lng: stopStartPt.lng,
        });
      }
      stopStartPt = null;
    }

    if (spd >= OVERSPEED_LIMIT_KMH) {
      if (!overspeedEpisode || spd > overspeedEpisode.peak) {
        overspeedEpisode = {
          id: `overspeed-${pt.time}-${i}`,
          peak: spd,
          time: pt.time,
          lat: pt.lat,
          lng: pt.lng,
        };
      }
    } else if (overspeedEpisode) {
      events.push({
        id: overspeedEpisode.id,
        type: "overspeed",
        title: `Over-speed (${Math.round(overspeedEpisode.peak)} km/h)`,
        time: overspeedEpisode.time,
        lat: overspeedEpisode.lat,
        lng: overspeedEpisode.lng,
      });
      overspeedEpisode = null;
    }
  }

  if (stopStartPt && rawPoints.length > 0) {
    const tailPt = rawPoints[rawPoints.length - 1];
    const durMin = Math.round(
      (new Date(tailPt.time).getTime() - new Date(stopStartPt.time).getTime()) / 60000
    );
    if (durMin >= STOP_MIN_DURATION_MINUTES) {
      events.push({
        id: `stop-tail-${stopStartPt.time}`,
        type: "stop",
        durationMin: durMin,
        title: `Stopped (${formatDurationMinutes(durMin)})`,
        time: stopStartPt.time,
        endTime: tailPt.time,
        lat: stopStartPt.lat,
        lng: stopStartPt.lng,
      });
    }
  }

  if (overspeedEpisode) {
    events.push({
      id: overspeedEpisode.id,
      type: "overspeed",
      title: `Over-speed (${Math.round(overspeedEpisode.peak)} km/h)`,
      time: overspeedEpisode.time,
      lat: overspeedEpisode.lat,
      lng: overspeedEpisode.lng,
    });
  }

  return events.reverse();
};

const mapSummaryEvents = (apiSummary) => {
  const rawHalts = Array.isArray(apiSummary?.halts)
    ? apiSummary.halts
    : Array.isArray(apiSummary?.stops)
      ? apiSummary.stops
      : null;
  if (!rawHalts) return null;

  return rawHalts
    .map((h, i) => {
      const lat = Number(h.lat ?? h.latitude);
      const lng = Number(h.lng ?? h.longitude);
      const time = h.startTime || h.start || h.time;
      const endTime = h.endTime || h.end || time;
      const durationMin = Math.round(
        h.durationMinutes ?? h.durationMin ?? ((new Date(endTime) - new Date(time)) / 60000 || 0)
      );
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || durationMin < STOP_MIN_DURATION_MINUTES) {
        return null;
      }
      return {
        id: h.id || `api-stop-${time || i}-${i}`,
        type: "stop",
        durationMin,
        title: `Stopped (${formatDurationMinutes(durationMin)})`,
        time,
        endTime,
        lat,
        lng,
      };
    })
    .filter(Boolean)
    .reverse();
};

/**
 * Completed-mode trip snapshot sourced directly from Fleet Vision /history summary
 * (avoids recomputing distance, Drive, Idle, Stop, Max/Avg speed, and halts when provided).
 */
export const buildCompletedSnapshot = (rawPoints = [], apiSummary = null) => {
  const count = Array.isArray(rawPoints) ? rawPoints.length : 0;
  const latestPoint = count > 0 ? rawPoints[count - 1] : null;
  const rawStartOdo = apiSummary?.startOdometer ?? rawPoints[0]?.odometer ?? null;
  const rawEndOdo = apiSummary?.endOdometer ?? latestPoint?.odometer ?? null;

  let distanceKm = apiSummary?.totalDistanceKm ?? apiSummary?.distanceKm ?? null;
  const odoScaleKm = getOdometerScaleToKm(rawStartOdo, rawEndOdo, distanceKm);
  const startOdometer = rawStartOdo != null ? Number((Number(rawStartOdo) * odoScaleKm).toFixed(1)) : null;
  const endOdometer = rawEndOdo != null ? Number((Number(rawEndOdo) * odoScaleKm).toFixed(1)) : null;

  if (distanceKm == null && count >= 2) {
    if (startOdometer != null && endOdometer != null && endOdometer >= startOdometer) {
      distanceKm = Number((endOdometer - startOdometer).toFixed(2));
    }
  } else if (distanceKm != null) {
    distanceKm = Number(Number(distanceKm).toFixed(2));
  }

  const driveMin = Math.round(
    apiSummary?.drivingDurationMinutes ?? apiSummary?.driveMinutes ?? 0
  );
  const idleMin = Math.round(
    apiSummary?.idleDurationMinutes ?? apiSummary?.idleMinutes ?? 0
  );
  const stopMin = Math.round(
    apiSummary?.stopDurationMinutes ?? apiSummary?.stopMinutes ?? 0
  );
  const maxSpeed = Math.round(
    apiSummary?.maxSpeedKmh ?? apiSummary?.maxSpeed ?? 0
  );
  const avgSpeed = Number(
    Number(apiSummary?.avgSpeedKmh ?? apiSummary?.avgSpeed ?? 0).toFixed(1)
  );

  const summaryStops = mapSummaryEvents(apiSummary);
  const events = summaryStops ?? extractTripEvents(rawPoints);
  const { longHalts, shortStops, overspeedCount } = partitionEvents(events);
  const firstMovingPoint =
    rawPoints.find((pt) => Number(pt?.speed ?? 0) > STOP_SPEED_THRESHOLD_KMH) || null;

  return {
    count,
    latestPoint,
    firstPoint: rawPoints[0] || null,
    firstMovingPoint,
    currentStoppedSinceMs: null,
    startOdometer,
    endOdometer,
    distanceKm,
    analytics: apiSummary
      ? { driveMin, idleMin, stopMin, avgSpeed, maxSpeed }
      : EMPTY_ANALYTICS,
    events,
    longHalts,
    shortStops,
    overspeedCount,
  };
};

/** Create incremental live analytics & events tracker (Live mode only, O(k) per batch). */
export const createIncrementalTracker = (initialPoints = [], apiSummary = null) => {
  const state = {
    driveMs:
      apiSummary?.drivingDurationMinutes != null
        ? apiSummary.drivingDurationMinutes * 60000
        : 0,
    idleMs:
      apiSummary?.idleDurationMinutes != null
        ? apiSummary.idleDurationMinutes * 60000
        : 0,
    stopMs:
      apiSummary?.stopDurationMinutes != null
        ? apiSummary.stopDurationMinutes * 60000
        : 0,
    hasSummaryDurations: apiSummary?.drivingDurationMinutes != null,
    speedSum: 0,
    movingCount: 0,
    maxSpeed: apiSummary?.maxSpeedKmh ?? 0,
    avgSpeedOverride: apiSummary?.avgSpeedKmh ?? null,
    totalDistanceKm: apiSummary?.totalDistanceKm ?? null,
    firstOdometer: initialPoints[0]?.odometer ?? null,
    lastPt: null,
    openStop: null,
    openOverspeed: null,
    events: [],
    eventSeq: 0,
  };

  if (initialPoints.length > 0) {
    appendPointsToTracker(state, initialPoints, true);
  }
  return state;
};

export const appendPointsToTracker = (
  state,
  newPoints = [],
  skipSummaryDurations = false
) => {
  for (const pt of newPoints) {
    const spd = Number(pt.speed ?? 0);
    const tMs = new Date(pt.time).getTime();

    if (spd > state.maxSpeed) state.maxSpeed = spd;
    if (spd > STOP_SPEED_THRESHOLD_KMH) {
      state.speedSum += spd;
      state.movingCount++;
    }
    if (state.firstOdometer == null && pt.odometer != null) {
      state.firstOdometer = pt.odometer;
    }

    if (state.lastPt) {
      const prevMs = new Date(state.lastPt.time).getTime();
      const dt = Math.min(15 * 60 * 1000, Math.max(0, tMs - prevMs));
      if (!skipSummaryDurations || !state.hasSummaryDurations) {
        if (spd > STOP_SPEED_THRESHOLD_KMH) {
          state.driveMs += dt;
        } else {
          classifyStopDuration(state, dt, pt.ignition);
        }
      }
    }

    if (spd <= STOP_SPEED_THRESHOLD_KMH) {
      if (!state.openStop) {
        state.openStop = {
          id: `stop-${++state.eventSeq}`,
          startMs: tMs,
          startTime: pt.time,
          endMs: tMs,
          endTime: pt.time,
          lat: pt.lat,
          lng: pt.lng,
          committedIndex: -1,
        };
      } else {
        state.openStop.endMs = tMs;
        state.openStop.endTime = pt.time;
        const durationMin = Math.round((tMs - state.openStop.startMs) / 60000);
        if (durationMin >= STOP_MIN_DURATION_MINUTES) {
          const evtObj = {
            id: state.openStop.id,
            type: "stop",
            durationMin,
            title: `Stopped (${formatDurationMinutes(durationMin)})`,
            time: state.openStop.startTime,
            endTime: pt.time,
            lat: state.openStop.lat,
            lng: state.openStop.lng,
          };
          if (state.openStop.committedIndex === -1) {
            state.events.unshift(evtObj);
            state.openStop.committedIndex = 0;
            if (state.openOverspeed && state.openOverspeed.committedIndex !== -1) {
              state.openOverspeed.committedIndex += 1;
            }
          } else {
            state.events[state.openStop.committedIndex] = evtObj;
          }
        }
      }
    } else {
      state.openStop = null;
    }

    if (spd >= OVERSPEED_LIMIT_KMH) {
      if (!state.openOverspeed) {
        state.openOverspeed = {
          id: `overspeed-${++state.eventSeq}`,
          peakSpeed: spd,
          time: pt.time,
          lat: pt.lat,
          lng: pt.lng,
          committedIndex: 0,
        };
        state.events.unshift({
          id: state.openOverspeed.id,
          type: "overspeed",
          title: `Over-speed (${Math.round(spd)} km/h)`,
          time: pt.time,
          lat: pt.lat,
          lng: pt.lng,
        });
        if (state.openStop && state.openStop.committedIndex !== -1) {
          state.openStop.committedIndex += 1;
        }
      } else if (spd > state.openOverspeed.peakSpeed) {
        state.openOverspeed.peakSpeed = spd;
        state.openOverspeed.time = pt.time;
        state.openOverspeed.lat = pt.lat;
        state.openOverspeed.lng = pt.lng;
        state.events[state.openOverspeed.committedIndex] = {
          id: state.openOverspeed.id,
          type: "overspeed",
          title: `Over-speed (${Math.round(spd)} km/h)`,
          time: pt.time,
          lat: pt.lat,
          lng: pt.lng,
        };
      }
    } else {
      state.openOverspeed = null;
    }

    state.lastPt = pt;
  }
};

export const getTrackerSnapshot = (state, rawPoints) => {
  const lastPt = rawPoints.length > 0 ? rawPoints[rawPoints.length - 1] : null;
  const firstOdoRaw = state.firstOdometer ?? rawPoints[0]?.odometer ?? null;
  const lastOdoRaw = lastPt?.odometer ?? null;
  let distanceKm = state.totalDistanceKm;
  const odoScaleKm = getOdometerScaleToKm(firstOdoRaw, lastOdoRaw, distanceKm);
  const startOdometer = firstOdoRaw != null ? Number((Number(firstOdoRaw) * odoScaleKm).toFixed(1)) : null;
  const endOdometer = lastOdoRaw != null ? Number((Number(lastOdoRaw) * odoScaleKm).toFixed(1)) : null;

  if (distanceKm == null && rawPoints.length >= 2) {
    if (startOdometer != null && endOdometer != null && endOdometer >= startOdometer) {
      distanceKm = Number((endOdometer - startOdometer).toFixed(2));
    }
  }
  const eventsCopy = [...state.events];
  const { longHalts, shortStops, overspeedCount } = partitionEvents(eventsCopy);
  const firstMovingPoint =
    rawPoints.find((pt) => Number(pt?.speed ?? 0) > STOP_SPEED_THRESHOLD_KMH) || null;

  return {
    count: rawPoints.length,
    latestPoint: lastPt,
    firstPoint: rawPoints[0] || null,
    firstMovingPoint,
    currentStoppedSinceMs: computeStoppedSinceMs(rawPoints),
    startOdometer,
    endOdometer,
    distanceKm,
    analytics: {
      driveMin: Math.round(state.driveMs / 60000),
      idleMin: Math.round(state.idleMs / 60000),
      stopMin: Math.round(state.stopMs / 60000),
      avgSpeed:
        state.avgSpeedOverride != null && rawPoints.length === 0
          ? state.avgSpeedOverride
          : state.movingCount > 0
            ? Number((state.speedSum / state.movingCount).toFixed(1))
            : state.avgSpeedOverride ?? 0,
      maxSpeed: Math.round(state.maxSpeed || 0),
    },
    events: eventsCopy,
    longHalts,
    shortStops,
    overspeedCount,
  };
};
