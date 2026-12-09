// Centralized plain-English user-facing strings for Goods-Owner GPS View.
// Structured as flat constants/builders so Hindi (hi) / Gujarati (gu) locales can be plugged in later.

export const GPS_STRINGS = {
  badges: {
    inTransit: "In transit",
    stopped: "Stopped",
    noSignal: "No signal",
    offline: "Offline",
    reconnecting: "Reconnecting…",
    delivered: "Delivered",
  },

  headlines: {
    inTransit: (speedKmh) => `In transit · ${speedKmh} km/h`,
    stopped: (place, sinceDur) =>
      place ? `Stopped at ${place} · since ${sinceDur}` : `Stopped · since ${sinceDur}`,
    noSignal: (mins, place) =>
      place
        ? `No signal for ${mins} min · last seen near ${place}`
        : `No signal for ${mins} min`,
    delivered: (dateStr) => `Delivered · ${dateStr}`,
    awaitingSignal: "Waiting for truck location…",
  },

  updatedAgo: (rel) => `Updated ${rel}`,
  updatedJustNow: "Updated just now",

  geo: {
    nearPrefix: (place) => `Near ${place}`,
    fallbackCoord: (lat, lng) => `${Number(lat).toFixed(4)}, ${Number(lng).toFixed(4)}`,
  },

  progress: {
    summary: (pct, kmLeft) => `${pct}% · ${Math.round(kmLeft)} km to go`,
    etaLabel: "Estimate",
    estimatedArrival: (whenStr) => `Estimated arrival: ${whenStr}`,
    etaPausedStopped: "Arrival time will update once moving",
  },

  sheet: {
    titleLive: "Live status",
    titleCompleted: "Trip details",
    shipmentHeading: "Shipment",
    fromTo: (from, to) => `${from} → ${to}`,
    driverNotAssigned: "Driver not assigned",
    callDriver: "Call driver",
    tollBoothBtn: "Toll Booth Checkpoints",
    followSwitch: "Follow",
    recenter: "Re-center",
  },

  kpis: {
    distanceTravelled: "Distance travelled",
    timeOnRoad: "Time on road",
    averageSpeed: "Average speed",
    haltsLongOnly: "Halts",
    haltsSub: "15+ min stops",
    safetyAlerts: (count) =>
      count === 1 ? "1 over-speed alert" : `${count} over-speed alerts`,
    atScrubber: (timeStr, speedKmh) => `At ${timeStr} · ${speedKmh} km/h`,
  },

  timeline: {
    heading: "Trip timeline",
    lrCreated: "LR created",
    loaded: "1-Loaded (GPS start)",
    departed: "Departed",
    tollCrossed: (name) => `Crossed ${name}`,
    longHalt: (place, dur) => (place ? `Halt at ${place} · ${dur}` : `Halt · ${dur}`),
    reachedDest: (dest) => (dest ? `Reached ${dest}` : "Reached destination"),
    offloaded: "Offloaded",
    empty: "No trip milestones recorded yet.",
  },

  halts: {
    heading: (count) => `Halts (${count})`,
    allStopsToggle: (shortCount) =>
      shortCount > 0 ? `All stops (+${shortCount} short)` : "All stops",
    hideAllStops: "Hide short stops",
    rowFormat: (place, dur, range) =>
      `Halt · ${place || "en route"} · ${dur} · ${range}`,
    shortStopFormat: (place, dur, range) =>
      `Stop · ${place || "en route"} · ${dur} · ${range}`,
    noneLong: "No halts of 15+ minutes on this trip",
  },

  details: {
    heading: "Details",
    moving: "Moving",
    waitingEngineOn: "Waiting with engine on",
    parked: "Parked",
  },

  technical: {
    heading: "Technical details",
    imei: "GPS IMEI",
    pointCount: "GPS points",
    odometer: "Odometer",
    mapStyle: "Map style",
  },

  states: {
    loadingMap: "Loading map…",
    usingStandardMap: "Using standard map",
    gpsNotLinkedTitle: "GPS not linked",
    gpsImeiNotFoundTitle: "GPS IMEI not found",
    gpsNotLinkedBody: (contact) =>
      `Live tracking isn't available for this vehicle yet. Contact ${contact || "support"} for the location.`,
    noDataTitle: "No data in this period",
    noDataBody: (vehicleNo, startStr, endStr) =>
      `No data in this period for ${vehicleNo || "this vehicle"} (${startStr} to ${endStr}).`,
    noDataRetentionTitle: "GPS history outside retention window",
    noDataRetentionBody: (vehicleNo, startStr, endStr) =>
      `No stored telemetry found for ${vehicleNo || "this vehicle"} (${startStr} to ${endStr}). GPS telemetry is only retained for roughly the last 2 months.`,
    beforeTelemetryTitle: "GPS data starts from 20 Nov 2026",
    beforeTelemetryBody: (vehicleNo, lrDateStr) =>
      `GPS telemetry storage began on 20 Nov 2026. No GPS route data is available for ${vehicleNo || "this vehicle"} (LR date: ${lrDateStr}).`,
    offlineBanner: (timeStr, place) =>
      place
        ? `Last seen ${timeStr} near ${place}. The truck may be in a low-signal area.`
        : `Last seen ${timeStr}. The truck may be in a low-signal area.`,
    errorTitle: "Unable to load trip tracking",
    retry: "Retry",
  },

  controls: {
    closeModal: "Close tracking window",
    switchStyle: (cur) => `Switch map style (current: ${cur})`,
    fitRoute: "Fit full route on map",
    followVehicle: "Follow live truck on map",
    unlockFollow: "Following live truck (tap to unlock)",
    zoomIn: "Zoom in",
    zoomOut: "Zoom out",
    enterFullscreen: "Enter fullscreen map",
    exitFullscreen: "Exit fullscreen map",
    playReplay: "Play trip replay",
    pauseReplay: "Pause trip replay",
    resetReplay: "Reset replay to start",
    replaySpeed: "Replay speed",
    replayTimeline: "Trip replay timeline",
  },
};
