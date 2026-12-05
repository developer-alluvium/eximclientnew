import React, { useState, useEffect, useRef, useMemo, useCallback, useContext } from "react";
import {
  Dialog,
  Box,
  Typography,
  IconButton,
  Button,
  Chip,
  Skeleton,
  Collapse,
  useMediaQuery,
} from "@mui/material";
import {
  Close as CloseIcon,
  GpsFixed as GpsFixedIcon,
  LocalShipping as LocalShippingIcon,
  Speed as SpeedIcon,
  Route as RouteIcon,
  AccessTime as TimeIcon,
  PauseCircleOutline as HaltIcon,
  MyLocation as FollowIcon,
  KeyboardArrowUp as ChevronUpIcon,
  KeyboardArrowDown as ChevronDownIcon,
  Phone as PhoneIcon,
  Place as PlaceIcon,
  ErrorOutline as ErrorIcon,
  ContentCopy as CopyIcon,
  Check as CheckIcon,
  InfoOutlined as TechIcon,
  ShieldOutlined as SafetyIcon,
  Refresh as RetryIcon,
} from "@mui/icons-material";
import "../../styles/vehicleGpsModal.scss";
import { UserContext } from "../../context/UserContext";
import {
  loadGoogleMapsApi,
  subscribeGoogleMapsAuthError,
  createGoogleHtmlMarker,
  getGoogleMapOptionsForStyle,
  offsetCenterForPadding,
  projectLngLatMercator,
  unprojectMercatorPx,
} from "../../utils/googleMapsLoader";

import {
  STREET_STYLE,
  DUSK_STYLE,
  SATELLITE_STYLE,
  STALE_NO_SIGNAL_MS,
  STALE_OFFLINE_MS,
  STOP_SPEED_THRESHOLD_KMH,
  ETA_STOP_HIDE_MINUTES,
  getStoredMapStyle,
  saveMapStyle,
  getSpeedColor,
  binarySearchTimeIndex,
  computeLodProgressRatio,
  getLodTierForZoom,
  haversineKm,
  shortestAngleDiffDeg,
  getTruckZoomScale,
  createInitialHeadingState,
  evaluateStabilizedHeading,
  formatDurationMinutes,
  formatEtaLabelIST,
  formatFullDateIST,
  formatRelativePing,
  formatShortDateTimeIST,
  maskImei,
  parseFlexibleDateTime,
  getCleanPlayZoom,
  stepPlaybackCamera,
} from "./gps/gpsMath";
import {
  TRUCK_STATES,
  TRUCK_TOP_DOWN_SVG,
  getTruckCssVars,
} from "./gps/truckMarkerIcon";
import GpsDebugOverlay, {
  isGpsDebugEnabled,
  createDebugCounters,
  DEFAULT_DEBUG_TOGGLES,
  attachMapDebugInstrument,
} from "./gps/GpsDebugOverlay";
import { GPS_STRINGS } from "./gps/gpsStrings";
import { buildCompletedSnapshot } from "./gps/tripAnalytics";
import { useGpsStream } from "./gps/useGpsStream";
import { useReplayClock } from "./gps/useReplayClock";
import { useMapboxPlaces } from "./gps/useMapboxPlaces";
import MapControlStack from "./gps/MapControlStack";
import TripEventsList from "./gps/TripEventsList";
import TripTimeline from "./gps/TripTimeline";
import LiveStatusStrip, { ReplayControlsDock } from "./gps/LiveStatusStrip";

const SNAP_ORDER = ["peek", "half", "full"];
const PHONE_PEEK_HEIGHT_PX = 166;
const PHONE_TOP_CLEARANCE_PX = 56;
// Temporarily hide the route progress % / Estimated arrival (ETA) card in the GPS drawer
const SHOW_PROGRESS_AND_ETA_CARD = false;

const collapseOneStep = (snap) => {
  if (snap === "full") return "half";
  if (snap === "half") return "peek";
  return "peek";
};

const expandOneStep = (snap) => {
  if (snap === "peek") return "half";
  if (snap === "half") return "full";
  return "full";
};

const cycleSnapStep = (snap) =>
  SNAP_ORDER[(SNAP_ORDER.indexOf(snap) + 1) % SNAP_ORDER.length];

const buildUpdatedTimeText = (pt, nowMs = Date.now()) => {
  if (!pt?.time) return GPS_STRINGS.updatedJustNow;
  const rel = formatRelativePing(pt.time, nowMs);
  return rel === "just now" ? GPS_STRINGS.updatedJustNow : GPS_STRINGS.updatedAgo(rel);
};

const resolveTruckVisualState = (pt, isCompleted, atCompletedEnd, nowMs = Date.now()) => {
  if (isCompleted && atCompletedEnd) return TRUCK_STATES.DELIVERED;
  if (!isCompleted && pt?.time) {
    const ts = new Date(pt.time).getTime();
    if (!isNaN(ts) && Math.max(0, nowMs - ts) > STALE_NO_SIGNAL_MS) {
      return TRUCK_STATES.NO_SIGNAL;
    }
  }
  const spd = pt?.speed != null && pt.speed !== "" ? Number(pt.speed) : null;
  if (spd != null && Number.isFinite(spd) && spd <= STOP_SPEED_THRESHOLD_KMH) {
    return TRUCK_STATES.STOPPED;
  }
  return TRUCK_STATES.MOVING;
};

const applyTruckMarkerAppearance = (
  el,
  { visualState, vehicleText, updatedText, lastSeenShort, hasValidHeading }
) => {
  if (!el) return;
  const appearanceKey = `${visualState}|${hasValidHeading ? 1 : 0}|${updatedText}|${lastSeenShort}|${vehicleText || ""}`;
  if (el.dataset.appearanceKey === appearanceKey) return;
  el.dataset.appearanceKey = appearanceKey;

  el.dataset.state = visualState;
  el.dataset.noHeading = hasValidHeading ? "false" : "true";

  const cssVars = getTruckCssVars(visualState);
  Object.entries(cssVars).forEach(([k, v]) => {
    el.style.setProperty(k, v);
  });

  const lastSeenEl = el._lastSeenEl || (el._lastSeenEl = el.querySelector(".truck-last-seen-label"));
  if (lastSeenEl) {
    const showLastSeen = visualState === TRUCK_STATES.NO_SIGNAL && Boolean(lastSeenShort);
    lastSeenEl.textContent = showLastSeen ? lastSeenShort : "";
    lastSeenEl.classList.toggle("has-text", showLastSeen);
  }

  const vehEl = el._vehEl || (el._vehEl = el.querySelector(".truck-tooltip-veh"));
  if (vehEl) vehEl.textContent = vehicleText || "Vehicle";
  const timeEl = el._timeEl || (el._timeEl = el.querySelector(".truck-tooltip-time"));
  if (timeEl) timeEl.textContent = updatedText || "";

  el.setAttribute(
    "aria-label",
    `${vehicleText || "Vehicle"} · ${updatedText || "GPS location"}. Tap to view status.`
  );
};

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return undefined;
    }
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e) => setReduced(Boolean(e.matches));
    setReduced(Boolean(mq.matches));
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return reduced;
}

export default function VehicleGpsTrackingModal({
  open,
  onClose,
  row,
  onOpenTollBooth,
}) {
  // Responsive device breakpoints:
  // 1) Phone Portrait (<=600px, >=500px height): Full-bleed map + transform 3-snap sheet
  // 2) Phone Landscape (height <500px, width <=960px): Side panel instead of bottom sheet
  // 3) Tablet (601-1024px, height >=500px): Map >=55% on top + 4-col KPI dock
  // 4) Desktop (>=1025px, height >=500px): Map left + 350px sidebar right
  const isSmallWidth = useMediaQuery("(max-width:600px)");
  const isPhoneLandscape = useMediaQuery("(max-height:499px) and (max-width:960px)");
  const isPhonePortrait = isSmallWidth && !isPhoneLandscape;
  const isPhoneAny = isPhonePortrait || isPhoneLandscape;
  const isTablet = useMediaQuery("(min-width:601px) and (max-width:1024px) and (min-height:500px)");
  const prefersReducedMotion = usePrefersReducedMotion();

  const { user } = useContext(UserContext) || {};
  const userRole = String(user?.role || "").toLowerCase();
  const isAdminOrInternalUser =
    userRole === "admin" ||
    userRole === "superadmin" ||
    Boolean(user?.isInternal || user?.is_internal);

  const isCompleted = Boolean(row?.lr_completed);
  const vehicleNo = row?.vehicle_no ? String(row.vehicle_no).trim() : "";
  const hasRealVehicleNo = Boolean(
    vehicleNo && !["na", "n/a", "null", "undefined"].includes(vehicleNo.toLowerCase())
  );
  const originLabel = row?.goods_pickup ? String(row.goods_pickup).trim() : "Trip Start";
  const destLabel = row?.goods_delivery ? String(row.goods_delivery).trim() : "Destination";

  const rowGpsImei =
    row?.GPS_IMEI && String(row.GPS_IMEI).trim()
      ? String(row.GPS_IMEI).trim()
      : "";
  const gpsNotLinked = !rowGpsImei && !hasRealVehicleNo;

  const containerNo = row?.container_number || "N/A";
  const lrNo = row?.lr_no || row?.tr_no || "N/A";
  const driverPhone = row?.driver_phone ? String(row.driver_phone).trim() : "";
  const hasDriverPhone =
    driverPhone && !["na", "null", "undefined"].includes(driverPhone.toLowerCase());

  const driverNameRaw = row?.driver_name ? String(row.driver_name).trim() : "";
  const hasDriverName =
    driverNameRaw && !["na", "n/a", "null", "undefined"].includes(driverNameRaw.toLowerCase());
  const displayDriverName = hasDriverName
    ? driverNameRaw
    : GPS_STRINGS.sheet.driverNotAssigned;
  const maskedImei = useMemo(() => maskImei(rowGpsImei), [rowGpsImei]);

  // Map & UI state
  const [mapContainerEl, setMapContainerEl] = useState(null);
  const [mapStyle, setMapStyle] = useState(() => getStoredMapStyle());
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState("");
  const [followVehicle, setFollowVehicle] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [eventsExpanded, setEventsExpanded] = useState(true);
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const [techExpanded, setTechExpanded] = useState(false);
  const [sheetSnap, setSheetSnap] = useState("peek");
  const [viewportH, setViewportH] = useState(() =>
    typeof window !== "undefined" ? window.innerHeight || 720 : 720
  );
  const [isHudColliding, setIsHudColliding] = useState(false);
  const [copiedIdKey, setCopiedIdKey] = useState("");

  // Shared refs
  const mapRef = useRef(null);
  const mapReadyRef = useRef(false);
  const hudPillRef = useRef(null);
  const sheetRef = useRef(null);
  const sheetBodyRef = useRef(null);
  const sheetSnapRef = useRef("peek");
  const prevOpenRef = useRef(false);
  const pushedHistoryRef = useRef(false);
  const originMarkerRef = useRef(null);
  const destMarkerRef = useRef(null);
  const hasFittedInitialBoundsRef = useRef(false);
  const pointsRef = useRef([]);
  const displayPointsRef = useRef([]);
  const displayLodsRef = useRef({ coarse: [], medium: [], fine: [], meta: {} });
  const activeLodTierRef = useRef("medium");
  const activeLodMetaRef = useRef(null);
  const syncedRoutePointsRef = useRef(null);
  const lastTrimProgressRef = useRef(-1);
  const replayLookupRef = useRef(null);
  const followVehicleRef = useRef(true);
  const copyTimerRef = useRef(null);
  const isInitialStyleMountRef = useRef(true);
  const currentStyleRef = useRef(mapStyle);
  const playbackIdxForStyleRef = useRef(0);
  const headerDragRef = useRef({
    active: false,
    pointerId: null,
    startY: 0,
    startTranslateY: 0,
    lastY: 0,
    lastTime: 0,
    velocityY: 0,
    moved: 0,
  });
  const bodyGestureRef = useRef({
    active: false,
    startY: 0,
    startedAtTop: false,
    handled: false,
  });
  const truckAnimStateRef = useRef({
    lng: null,
    lat: null,
    bearing: 0,
    targetLng: null,
    targetLat: null,
    targetBearing: 0,
    hasValidHeading: false,
    rafId: null,
  });
  const headingStateRef = useRef(createInitialHeadingState());
  const cameraFollowRef = useRef({ lng: null, lat: null });
  const appliedPaddingKeyRef = useRef("");
  const lastZoomScaleRef = useRef("");
  const lastOriginPinKeyRef = useRef("");
  const lastDestPinKeyRef = useRef("");
  const tooltipTimerRef = useRef(null);
  const isPhonePortraitRef = useRef(isPhonePortrait);
  const vehicleNoRef = useRef(vehicleNo);
  const googleMapsApiRef = useRef(null);
  const infoWindowRef = useRef(null);
  const routeOverlaysRef = useRef({
    fullShadow: null,
    fullCasing: null,
    fullCore: null,
    traveledShadow: null,
    traveledCasing: null,
    traveledCore: null,
    traveledMvc: null,
    liveSegments: [],
    fullLatLngs: [],
    fullCumRatios: [],
    committedCount: 0,
  });
  const truckMarkerOverlayRef = useRef(null);
  const truckOverlayElRef = useRef(null);
  const lastTruckVisualStateRef = useRef(TRUCK_STATES.MOVING);
  const isPlayingRef = useRef(false);
  const isProgrammaticMoveRef = useRef(false);
  const isInitialPlayTransitionRef = useRef(false);
  const playTransitionCleanupRef = useRef(null);
  const programmaticCleanupRef = useRef(null);
  const lastStageSizeRef = useRef({ w: 0, h: 0 });
  const resizeRafRef = useRef(null);
  const debugEnabled = useMemo(() => isGpsDebugEnabled(), []);
  const [debugToggles, setDebugToggles] = useState(DEFAULT_DEBUG_TOGGLES);
  const debugTogglesRef = useRef(DEFAULT_DEBUG_TOGGLES);
  debugTogglesRef.current = debugToggles;
  const debugCountersRef = useRef(createDebugCounters());
  if (debugEnabled) {
    debugCountersRef.current.modalReRenders += 1;
  }
  const [debugSnapshot, setDebugSnapshot] = useState(() => ({
    ...createDebugCounters(),
    rectStr: "0x0",
    sizeDeltaPx: 0,
  }));
  isPhonePortraitRef.current = isPhonePortrait;
  vehicleNoRef.current = vehicleNo;

  useEffect(() => {
    followVehicleRef.current = followVehicle;
  }, [followVehicle]);

  useEffect(() => {
    sheetSnapRef.current = sheetSnap;
    if (sheetSnap === "peek" && sheetBodyRef.current) {
      sheetBodyRef.current.scrollTop = 0;
    }
  }, [sheetSnap]);

  // Reset UI state strictly on modal open transition (never affected by 1s KPI ticks or SSE updates)
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      sheetSnapRef.current = "peek";
      setSheetSnap("peek");
      setEventsExpanded(true);
      setDetailsExpanded(false);
      setTechExpanded(false);
      setIsFullscreen(false);
      setFollowVehicle(true);
      setCopiedIdKey("");
    }
    prevOpenRef.current = open;
  }, [open]);

  // Track viewport height cleanly for transform sheet offsets
  useEffect(() => {
    if (!open || typeof window === "undefined") return undefined;
    const updateH = () => setViewportH(window.innerHeight || 720);
    updateH();
    window.addEventListener("resize", updateH);
    window.addEventListener("orientationchange", updateH);
    return () => {
      window.removeEventListener("resize", updateH);
      window.removeEventListener("orientationchange", updateH);
    };
  }, [open]);

  // Bottom sheet geometry (only used in isPhonePortrait)
  const sheetGeometry = useMemo(() => {
    const fullHeight = Math.max(320, viewportH - PHONE_TOP_CLEARANCE_PX);
    const halfVisible = Math.min(fullHeight, Math.round(viewportH * 0.5));
    const peekVisible = Math.min(fullHeight, PHONE_PEEK_HEIGHT_PX);
    const yFull = 0;
    const yHalf = Math.max(0, fullHeight - halfVisible);
    const yPeek = Math.max(0, fullHeight - peekVisible);
    const visibleForSnap = {
      peek: peekVisible,
      half: halfVisible,
      full: fullHeight,
    };
    const translateForSnap = {
      peek: yPeek,
      half: yHalf,
      full: yFull,
    };
    return {
      fullHeight,
      halfVisible,
      peekVisible,
      yFull,
      yHalf,
      yPeek,
      visibleForSnap,
      translateForSnap,
    };
  }, [viewportH]);

  const currentTranslateY = sheetGeometry.translateForSnap[sheetSnap] ?? sheetGeometry.yPeek;
  const currentSheetVisibleHeight =
    sheetGeometry.visibleForSnap[sheetSnap] ?? sheetGeometry.peekVisible;

  const commitSheetSnap = useCallback((nextSnap) => {
    sheetSnapRef.current = nextSnap;
    setSheetSnap(nextSnap);
  }, []);
  const commitSheetSnapRef = useRef(commitSheetSnap);
  commitSheetSnapRef.current = commitSheetSnap;

  const onCloseRef = useRef(onClose);
  const isOpenRef = useRef(open);
  const ignoreNextPopRef = useRef(0);
  onCloseRef.current = onClose;
  isOpenRef.current = open;

  // Android Hardware Back Button (`popstate`) + X cleanup (StrictMode-safe: never self-closes on mount cleanup)
  useEffect(() => {
    if (!open || !isPhonePortrait || typeof window === "undefined") return undefined;

    let active = true;
    const pushTimer = setTimeout(() => {
      if (!active || !isOpenRef.current) return;
      if (!pushedHistoryRef.current && !window.history.state?.gpsModalSheetGuard) {
        window.history.pushState({ gpsModalSheetGuard: true }, "");
        pushedHistoryRef.current = true;
      }
    }, 0);

    const handlePopState = () => {
      if (ignoreNextPopRef.current > 0) {
        ignoreNextPopRef.current -= 1;
        return;
      }
      if (!isOpenRef.current || !pushedHistoryRef.current) return;
      if (sheetSnapRef.current !== "peek") {
        const nextSnap = collapseOneStep(sheetSnapRef.current);
        commitSheetSnap(nextSnap);
        window.history.pushState({ gpsModalSheetGuard: true }, "");
        pushedHistoryRef.current = true;
      } else {
        pushedHistoryRef.current = false;
        onCloseRef.current?.();
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      active = false;
      clearTimeout(pushTimer);
      window.removeEventListener("popstate", handlePopState);
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        if (window.history.state?.gpsModalSheetGuard) {
          ignoreNextPopRef.current += 1;
          window.history.back();
          setTimeout(() => {
            if (ignoreNextPopRef.current > 0) ignoreNextPopRef.current -= 1;
          }, 250);
        }
      }
    };
  }, [open, isPhonePortrait, commitSheetSnap]);

  const handleCopyId = useCallback((key, value) => {
    if (!value || value === "N/A") return;
    try {
      navigator.clipboard?.writeText(String(value));
    } catch {
      // Ignore clipboard failures in restricted environments
    }
    setCopiedIdKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedIdKey(""), 1600);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const resetTruckAnimation = useCallback(() => {
    if (truckAnimStateRef.current.rafId) {
      cancelAnimationFrame(truckAnimStateRef.current.rafId);
    }
    if (tooltipTimerRef.current) {
      clearTimeout(tooltipTimerRef.current);
      tooltipTimerRef.current = null;
    }
    playTransitionCleanupRef.current?.();
    playTransitionCleanupRef.current = null;
    programmaticCleanupRef.current?.();
    programmaticCleanupRef.current = null;
    isProgrammaticMoveRef.current = false;
    isInitialPlayTransitionRef.current = false;
    headingStateRef.current = createInitialHeadingState();
    cameraFollowRef.current = { lng: null, lat: null };
    appliedPaddingKeyRef.current = "";
    lastZoomScaleRef.current = "";
    lastOriginPinKeyRef.current = "";
    lastDestPinKeyRef.current = "";
    activeLodTierRef.current = "medium";
    activeLodMetaRef.current = null;
    syncedRoutePointsRef.current = null;
    lastTrimProgressRef.current = -1;
    routeOverlaysRef.current.fullLatLngs = [];
    routeOverlaysRef.current.fullCumRatios = [];
    routeOverlaysRef.current.committedCount = 0;
    if (routeOverlaysRef.current.traveledMvc) {
      routeOverlaysRef.current.traveledMvc.clear();
    }
    truckAnimStateRef.current = {
      lng: null,
      lat: null,
      bearing: 0,
      targetLng: null,
      targetLat: null,
      targetBearing: 0,
      hasValidHeading: false,
      rafId: null,
    };
  }, []);

  // Visible map area padding: in Phone Portrait bottom matches current sheetVisibleHeight!
  const visibleMapPadding = useMemo(() => {
    const canvasH = mapContainerEl?.clientHeight || viewportH || 720;
    const canvasW =
      mapContainerEl?.clientWidth ||
      (typeof window !== "undefined" ? window.innerWidth : 1024);

    const topPad = isPhonePortrait ? (isCompleted ? 98 : 64) : isHudColliding ? 92 : 62;
    const rightPad = isPhoneAny ? 64 : 62;
    const leftPad = 18;

    let rawBottom = 22;
    if (isPhonePortrait) {
      rawBottom = currentSheetVisibleHeight + 10;
    }

    // Clamp so top + bottom always leave a valid centerable strip (>= 40px) even at Full snap
    const maxAllowedBottom = Math.max(24, canvasH - topPad - 40);
    const bottomPad = Math.min(rawBottom, maxAllowedBottom);
    const clampedRight = Math.min(rightPad, Math.max(20, canvasW - leftPad - 90));

    return { top: topPad, right: clampedRight, bottom: bottomPad, left: leftPad };
  }, [
    mapContainerEl,
    viewportH,
    isPhonePortrait,
    isPhoneAny,
    isCompleted,
    isHudColliding,
    currentSheetVisibleHeight,
  ]);

  const applyMapPaddingIfNeeded = useCallback((map, padding) => {
    if (!map || !padding || !debugTogglesRef.current.allowSetPadding) return;
    appliedPaddingKeyRef.current = `${padding.top}|${padding.right}|${padding.bottom}|${padding.left}`;
  }, []);

  const markProgrammaticMove = useCallback((map, fallbackMs = 750) => {
    programmaticCleanupRef.current?.();
    isProgrammaticMoveRef.current = true;
    const gMaps = googleMapsApiRef.current;
    if (!map || !gMaps) {
      isProgrammaticMoveRef.current = false;
      return;
    }
    let settled = false;
    let timer = null;
    let listener = null;
    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      listener?.remove?.();
      isProgrammaticMoveRef.current = false;
      programmaticCleanupRef.current = null;
    };
    listener = gMaps.event.addListenerOnce(map, "idle", done);
    timer = setTimeout(done, fallbackMs);
    programmaticCleanupRef.current = done;
  }, []);

  const handleFitBounds = useCallback(
    (duration = 650) => {
      const map = mapRef.current;
      const gMaps = googleMapsApiRef.current;
      const pts =
        displayPointsRef.current.length > 0 ? displayPointsRef.current : pointsRef.current;
      if (!map || !gMaps || pts.length === 0) return;

      applyMapPaddingIfNeeded(map, visibleMapPadding);
      const animMs = prefersReducedMotion ? 0 : duration;

      if (pts.length === 1) {
        if (animMs > 0) markProgrammaticMove(map, animMs + 180);
        else isProgrammaticMoveRef.current = true;
        const centered = offsetCenterForPadding(pts[0].lat, pts[0].lng, 14, visibleMapPadding);
        map.moveCamera({ center: centered, zoom: 14 });
        if (animMs <= 0) isProgrammaticMoveRef.current = false;
        return;
      }

      const bounds = new gMaps.LatLngBounds();
      pts.forEach((p) => bounds.extend({ lat: p.lat, lng: p.lng }));
      markProgrammaticMove(map, Math.max(350, animMs + 200));
      map.fitBounds(bounds, visibleMapPadding);
      gMaps.event.addListenerOnce(map, "idle", () => {
        if (map.getZoom() > 15) {
          map.setZoom(15);
        }
      });
    },
    [visibleMapPadding, prefersReducedMotion, applyMapPaddingIfNeeded, markProgrammaticMove]
  );

  // Position Google Maps OverlayView + heading + zoom scale in synchronous RAF/draw frame
  const syncTruckOverlayProjection = useCallback((map, worldHeading = null) => {
    const state = truckAnimStateRef.current;
    const el = truckOverlayElRef.current;
    const overlay = truckMarkerOverlayRef.current;
    if (!el || !map || state.lng == null || state.lat == null) return;
    if (el.style.display !== "flex") el.style.display = "flex";

    overlay?.setLngLat?.([state.lng, state.lat]);

    const heading = worldHeading ?? state.bearing ?? 0;
    const rotatorEl = el._rotatorEl || (el._rotatorEl = el.querySelector(".truck-rotator"));
    if (rotatorEl) {
      rotatorEl.style.transform = `rotate(${heading}deg)`;
    }
    const nextScale = String(getTruckZoomScale(map.getZoom?.() ?? 12));
    if (lastZoomScaleRef.current !== nextScale) {
      lastZoomScaleRef.current = nextScale;
      el.style.setProperty("--truck-zoom-scale", nextScale);
    }
  }, []);

  // Smooth RAF interpolation for truck glide & shortest-angle heading ease
  const animateTruckTo = useCallback(
    (
      targetLng,
      targetLat,
      targetBearing,
      durationMs = 500,
      replayMeta = null,
      hasValidHeading = true
    ) => {
      const map = mapRef.current;
      if (!map || !truckOverlayElRef.current) return;

      const state = truckAnimStateRef.current;
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }

      state.targetLng = targetLng;
      state.targetLat = targetLat;
      state.targetBearing = targetBearing;
      state.hasValidHeading = hasValidHeading;

      const effectiveDuration =
        prefersReducedMotion || (typeof document !== "undefined" && document.hidden)
          ? 0
          : durationMs;

      if (state.lng == null || state.lat == null || effectiveDuration <= 0) {
        state.lng = targetLng;
        state.lat = targetLat;
        if (replayMeta?.dtSec > 0 && !prefersReducedMotion && state.bearing != null) {
          const diff = shortestAngleDiffDeg(state.bearing, targetBearing);
          const alpha = 1 - Math.exp(-Math.max(0.008, replayMeta.dtSec) * 9.5);
          state.bearing = state.bearing + diff * alpha;
        } else {
          state.bearing = targetBearing;
        }
        syncTruckOverlayProjection(map, state.bearing);
        return;
      }

      const startLng = state.lng;
      const startLat = state.lat;
      const startBearing = state.bearing ?? targetBearing;
      const deltaBearing = shortestAngleDiffDeg(startBearing, targetBearing);
      const startTime = performance.now();

      const step = (now) => {
        if (document.hidden) {
          state.rafId = null;
          return;
        }
        const t = Math.min(1, (now - startTime) / effectiveDuration);
        const eased = 1 - Math.pow(1 - t, 3);

        const curLng = startLng + (targetLng - startLng) * eased;
        const curLat = startLat + (targetLat - startLat) * eased;
        const curBearing = startBearing + deltaBearing * eased;

        state.lng = curLng;
        state.lat = curLat;
        state.bearing = curBearing;

        syncTruckOverlayProjection(mapRef.current, curBearing);

        if (t < 1) {
          state.rafId = requestAnimationFrame(step);
        } else {
          state.rafId = null;
        }
      };

      state.rafId = requestAnimationFrame(step);
    },
    [prefersReducedMotion, syncTruckOverlayProjection]
  );

  // O(1) incremental Google Maps MVCArray update for Completed replay (shared across shadow/casing/core)
  const syncCompletedRouteProgress = useCallback(
    (map, progressRatio, customTip = null) => {
      const gMaps = googleMapsApiRef.current;
      const ro = routeOverlaysRef.current;
      if (!isCompleted || !map || !gMaps || !ro.traveledMvc || ro.fullLatLngs.length === 0) {
        return;
      }
      const safe = Math.min(1, Math.max(0, Number(progressRatio) || 0));
      if (
        Math.abs(safe - lastTrimProgressRef.current) < 1e-4 &&
        safe !== 0 &&
        safe !== 1 &&
        !customTip
      ) {
        return;
      }
      lastTrimProgressRef.current = safe;

      const mvc = ro.traveledMvc;
      const full = ro.fullLatLngs;

      if (safe <= 0) {
        mvc.clear();
        mvc.push(full[0]);
        ro.committedCount = 1;
        return;
      }
      if (safe >= 1) {
        if (mvc.getLength() !== full.length) {
          mvc.clear();
          for (let i = 0; i < full.length; i++) mvc.push(full[i]);
        }
        ro.committedCount = full.length;
        return;
      }

      const ratios = ro.fullCumRatios;
      const baseIdx = binarySearchTimeIndex(ratios, safe);
      const neededCommitted = Math.min(full.length, Math.max(1, baseIdx + 1));

      let tipLatLng = null;
      if (customTip && Array.isArray(customTip) && customTip.length >= 2) {
        tipLatLng = new gMaps.LatLng(customTip[1], customTip[0]);
      } else {
        const nextIdx = Math.min(full.length - 1, baseIdx + 1);
        const r0 = ratios[baseIdx] ?? 0;
        const r1 = ratios[nextIdx] ?? 1;
        const segFrac = r1 > r0 ? Math.min(1, Math.max(0, (safe - r0) / (r1 - r0))) : 0;
        const a = full[baseIdx];
        const b = full[nextIdx];
        tipLatLng = new gMaps.LatLng(
          a.lat() + (b.lat() - a.lat()) * segFrac,
          a.lng() + (b.lng() - a.lng()) * segFrac
        );
      }

      const curCommitted = ro.committedCount || 0;
      const curLen = mvc.getLength();

      if (neededCommitted < curCommitted || curLen === 0 || neededCommitted - curCommitted > 24) {
        mvc.clear();
        for (let i = 0; i < neededCommitted; i++) mvc.push(full[i]);
        mvc.push(tipLatLng);
      } else {
        // Pop old interpolated tip if present beyond committed count
        while (mvc.getLength() > curCommitted) {
          mvc.pop();
        }
        for (let i = curCommitted; i < neededCommitted; i++) {
          mvc.push(full[i]);
        }
        mvc.push(tipLatLng);
      }
      ro.committedCount = neededCommitted;
    },
    [isCompleted]
  );

  const clearRouteOverlays = useCallback(() => {
    const ro = routeOverlaysRef.current;
    [
      ro.fullShadow,
      ro.fullCasing,
      ro.fullCore,
      ro.traveledShadow,
      ro.traveledCasing,
      ro.traveledCore,
    ].forEach((poly) => poly?.setMap?.(null));
    ro.fullShadow = null;
    ro.fullCasing = null;
    ro.fullCore = null;
    ro.traveledShadow = null;
    ro.traveledCasing = null;
    ro.traveledCore = null;
    ro.traveledMvc = null;
    if (Array.isArray(ro.liveSegments)) {
      ro.liveSegments.forEach((seg) => seg?.setMap?.(null));
    }
    ro.liveSegments = [];
    ro.fullLatLngs = [];
    ro.fullCumRatios = [];
    ro.committedCount = 0;
  }, []);

  // Sync Google Maps Polylines (Completed uses zoom LOD + O(1) MVCArray progress; Live uses speed-grouped segments)
  const syncRouteLayers = useCallback(
    (map, rawPoints = [], simplifiedPoints = [], traveledIndex = 0, _force = false) => {
      const gMaps = googleMapsApiRef.current;
      const ro = routeOverlaysRef.current;
      if (!map || !gMaps) return;

      if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
        syncedRoutePointsRef.current = null;
        clearRouteOverlays();
        return;
      }

      syncedRoutePointsRef.current = rawPoints;

      let baseDisplay = simplifiedPoints;
      let activeMeta = null;
      if (isCompleted) {
        const curZoom = map.getZoom?.() ?? 10;
        const tier = getLodTierForZoom(curZoom, activeLodTierRef.current);
        activeLodTierRef.current = tier;
        const lodArr = displayLodsRef.current?.[tier];
        activeMeta = displayLodsRef.current?.meta?.[tier] || null;
        if (Array.isArray(lodArr) && lodArr.length > 0) {
          baseDisplay = lodArr;
          displayPointsRef.current = lodArr;
        }
        activeLodMetaRef.current = activeMeta;
      }

      if (!Array.isArray(baseDisplay) || baseDisplay.length === 0) {
        baseDisplay = rawPoints.map((p, i) => ({ ...p, rawIndex: i }));
      }

      const fullLatLngs = baseDisplay.map((p) => new gMaps.LatLng(p.lat, p.lng));

      if (isCompleted) {
        const lookup = replayLookupRef.current;
        const clampedIdx = Math.min(Math.max(0, traveledIndex), rawPoints.length - 1);
        const initialRatio = computeLodProgressRatio(
          activeMeta,
          rawPoints,
          clampedIdx,
          clampedIdx,
          0
        );

        const n = baseDisplay.length;
        const ratios = new Array(n).fill(0);
        const totalKm = activeMeta?.totalDistKm || lookup?.totalDistKm || 0;
        if (activeMeta?.cumDistKm && activeMeta.cumDistKm.length === n && totalKm > 0) {
          for (let i = 0; i < n; i++) ratios[i] = activeMeta.cumDistKm[i] / totalKm;
        } else if (n > 1) {
          for (let i = 0; i < n; i++) ratios[i] = i / (n - 1);
        }
        ro.fullLatLngs = fullLatLngs;
        ro.fullCumRatios = ratios;

        const arrowIcon = {
          icon: {
            path: gMaps.SymbolPath.FORWARD_OPEN_ARROW,
            scale: 2.1,
            strokeColor: "#ffffff",
            strokeWeight: 1.8,
            strokeOpacity: 0.9,
          },
          offset: "40px",
          repeat: "95px",
        };
        const dashIcon = {
          icon: {
            path: "M 0,-1 0,1",
            strokeColor: "#64748b",
            strokeOpacity: 0.92,
            strokeWeight: 3,
            scale: 3,
          },
          offset: "0",
          repeat: "14px",
        };

        if (!ro.fullShadow) {
          ro.fullShadow = new gMaps.Polyline({
            map,
            path: fullLatLngs,
            strokeColor: "#0f172a",
            strokeOpacity: 0.28,
            strokeWeight: 8.5,
            clickable: false,
            zIndex: 1,
          });
          ro.fullCasing = new gMaps.Polyline({
            map,
            path: fullLatLngs,
            strokeColor: "#ffffff",
            strokeOpacity: 0.88,
            strokeWeight: 6.5,
            clickable: false,
            zIndex: 2,
          });
          ro.fullCore = new gMaps.Polyline({
            map,
            path: fullLatLngs,
            strokeOpacity: 0,
            icons: [dashIcon, arrowIcon],
            clickable: false,
            zIndex: 3,
          });
        } else {
          ro.fullShadow.setPath(fullLatLngs);
          ro.fullCasing.setPath(fullLatLngs);
          ro.fullCore.setPath(fullLatLngs);
        }

        if (!ro.traveledMvc) {
          ro.traveledMvc = new gMaps.MVCArray();
          ro.traveledShadow = new gMaps.Polyline({
            map,
            path: ro.traveledMvc,
            strokeColor: "#0f172a",
            strokeOpacity: 0.4,
            strokeWeight: 10.5,
            clickable: false,
            zIndex: 4,
          });
          ro.traveledCasing = new gMaps.Polyline({
            map,
            path: ro.traveledMvc,
            strokeColor: "#ffffff",
            strokeOpacity: 0.96,
            strokeWeight: 8,
            clickable: false,
            zIndex: 5,
          });
          ro.traveledCore = new gMaps.Polyline({
            map,
            path: ro.traveledMvc,
            strokeColor: "#2563eb",
            strokeOpacity: 0.96,
            strokeWeight: 5,
            clickable: false,
            zIndex: 6,
          });
        }

        ro.committedCount = 0;
        lastTrimProgressRef.current = -1;
        const tipPt = rawPoints[clampedIdx];
        syncCompletedRouteProgress(
          map,
          initialRatio,
          tipPt ? [tipPt.lng, tipPt.lat] : null
        );
        return;
      }

      // Live mode: speed-colored grouped segments over continuous casing & directional arrows
      const clampedIdx = Math.min(Math.max(0, traveledIndex), rawPoints.length - 1);
      let traveledPts = baseDisplay.filter((p) => (p.rawIndex ?? 0) <= clampedIdx);
      const tipPt = rawPoints[clampedIdx];
      const lastDisplay = traveledPts[traveledPts.length - 1];
      if (
        tipPt &&
        (!lastDisplay || lastDisplay.lng !== tipPt.lng || lastDisplay.lat !== tipPt.lat)
      ) {
        traveledPts = [...traveledPts, tipPt];
      }

      const traveledLatLngs = traveledPts.map((p) => new gMaps.LatLng(p.lat, p.lng));
      const liveArrowIcon = {
        icon: {
          path: gMaps.SymbolPath.FORWARD_OPEN_ARROW,
          scale: 2.1,
          strokeColor: "#ffffff",
          strokeWeight: 1.8,
          strokeOpacity: 0.95,
        },
        offset: "40px",
        repeat: "95px",
      };

      if (!ro.fullShadow) {
        ro.fullShadow = new gMaps.Polyline({
          map,
          path: traveledLatLngs,
          strokeColor: "#0f172a",
          strokeOpacity: 0.4,
          strokeWeight: 10.5,
          clickable: false,
          zIndex: 4,
        });
        ro.fullCasing = new gMaps.Polyline({
          map,
          path: traveledLatLngs,
          strokeColor: "#ffffff",
          strokeOpacity: 0.96,
          strokeWeight: 8,
          icons: [liveArrowIcon],
          clickable: false,
          zIndex: 5,
        });
      } else {
        ro.fullShadow.setPath(traveledLatLngs);
        ro.fullCasing.setPath(traveledLatLngs);
      }

      if (Array.isArray(ro.liveSegments)) {
        ro.liveSegments.forEach((seg) => seg?.setMap?.(null));
      }
      const nextSegs = [];
      if (traveledPts.length >= 2) {
        let runColor = getSpeedColor(traveledPts[1].speed);
        let runPath = [traveledLatLngs[0], traveledLatLngs[1]];
        for (let i = 2; i < traveledPts.length; i++) {
          const c = getSpeedColor(traveledPts[i].speed);
          if (c === runColor) {
            runPath.push(traveledLatLngs[i]);
          } else {
            nextSegs.push(
              new gMaps.Polyline({
                map,
                path: runPath,
                strokeColor: runColor,
                strokeOpacity: 0.95,
                strokeWeight: 5,
                clickable: false,
                zIndex: 6,
              })
            );
            runColor = c;
            runPath = [traveledLatLngs[i - 1], traveledLatLngs[i]];
          }
        }
        nextSegs.push(
          new gMaps.Polyline({
            map,
            path: runPath,
            strokeColor: runColor,
            strokeOpacity: 0.95,
            strokeWeight: 5,
            clickable: false,
            zIndex: 6,
          })
        );
      }
      ro.liveSegments = nextSegs;
    },
    [isCompleted, clearRouteOverlays, syncCompletedRouteProgress]
  );

  // Place/update A, B (elevated above pin near truck/delivered), and top-down truck via Google OverlayView
  const updateMarkersDirect = useCallback(
    (map, rawPts, idx, durationMs = 500, customCoord = null, replayMeta = null) => {
      const gMaps = googleMapsApiRef.current;
      if (!map || !gMaps || !mapReadyRef.current || rawPts.length === 0) return;

      const firstPt = rawPts[0];
      const lastPt = rawPts[rawPts.length - 1];
      const safeIdx = Math.min(Math.max(0, idx), rawPts.length - 1);
      const atCompletedEnd = isCompleted && safeIdx >= rawPts.length - 1 && !customCoord;
      const currentPt = rawPts[safeIdx] || lastPt;
      const targetLng = customCoord ? customCoord[0] : currentPt.lng;
      const targetLat = customCoord ? customCoord[1] : currentPt.lat;

      const distToDestKm = lastPt
        ? haversineKm({ lat: targetLat, lng: targetLng }, lastPt)
        : Infinity;
      const nearOrAtDest = atCompletedEnd || distToDestKm <= 0.06;

      const originKey = `${firstPt.lng}|${firstPt.lat}|${originLabel}`;
      if (!originMarkerRef.current) {
        const wrap = document.createElement("div");
        wrap.className = "gps-pin-wrap is-origin gps-marker-pin-root";
        const badge = document.createElement("span");
        badge.className = "gps-pin-badge";
        badge.textContent = "A";
        const label = document.createElement("span");
        label.className = "gps-pin-label";
        label.textContent = originLabel;
        wrap.appendChild(badge);
        wrap.appendChild(label);

        const marker = createGoogleHtmlMarker(gMaps, map, {
          element: wrap,
          lat: firstPt.lat,
          lng: firstPt.lng,
          anchor: "bottom",
          zIndex: 12,
        });
        wrap.addEventListener("click", (e) => {
          e.stopPropagation();
          if (infoWindowRef.current) {
            infoWindowRef.current.setContent(
              `<div style="font-size:12px;line-height:1.4;color:#0f172a"><strong>Start: ${originLabel.replace(/</g, "&lt;")}</strong><br/>${formatShortDateTimeIST(firstPt.time)} IST</div>`
            );
            infoWindowRef.current.setPosition(marker.getPosition());
            infoWindowRef.current.open(map);
          }
        });
        originMarkerRef.current = marker;
        lastOriginPinKeyRef.current = originKey;
      } else if (lastOriginPinKeyRef.current !== originKey) {
        lastOriginPinKeyRef.current = originKey;
        originMarkerRef.current.setLngLat([firstPt.lng, firstPt.lat]);
        const labelEl = originMarkerRef.current.getElement()?.querySelector(".gps-pin-label");
        if (labelEl) labelEl.textContent = originLabel;
      }

      if (isCompleted && rawPts.length > 1) {
        const destText = atCompletedEnd ? `Delivered · ${destLabel}` : destLabel;
        const destKey = `${lastPt.lng}|${lastPt.lat}|${destText}|${nearOrAtDest ? 1 : 0}|${atCompletedEnd ? 1 : 0}`;
        if (!destMarkerRef.current) {
          const stack = document.createElement("div");
          stack.className = `gps-dest-pin-stack gps-marker-pin-root ${nearOrAtDest ? "is-near-truck" : ""}`;

          const card = document.createElement("div");
          card.className = `gps-dest-card ${atCompletedEnd ? "is-delivered" : ""}`;
          const badge = document.createElement("span");
          badge.className = "gps-dest-badge";
          badge.textContent = "B";
          const label = document.createElement("span");
          label.className = "gps-dest-label";
          label.textContent = destText;
          card.appendChild(badge);
          card.appendChild(label);

          const stem = document.createElement("span");
          stem.className = "gps-dest-stem";
          const dot = document.createElement("span");
          dot.className = "gps-dest-dot";

          stack.appendChild(card);
          stack.appendChild(stem);
          stack.appendChild(dot);

          const marker = createGoogleHtmlMarker(gMaps, map, {
            element: stack,
            lat: lastPt.lat,
            lng: lastPt.lng,
            anchor: "bottom",
            zIndex: 14,
          });
          stack.addEventListener("click", (e) => {
            e.stopPropagation();
            if (infoWindowRef.current) {
              infoWindowRef.current.setContent(
                `<div style="font-size:12px;line-height:1.4;color:#0f172a"><strong>Delivered: ${destLabel.replace(/</g, "&lt;")}</strong><br/>${formatShortDateTimeIST(lastPt.time)} IST</div>`
              );
              infoWindowRef.current.setPosition(marker.getPosition());
              infoWindowRef.current.open(map);
            }
          });
          destMarkerRef.current = marker;
          lastDestPinKeyRef.current = destKey;
        } else if (lastDestPinKeyRef.current !== destKey) {
          lastDestPinKeyRef.current = destKey;
          destMarkerRef.current.setLngLat([lastPt.lng, lastPt.lat]);
          const rootEl = destMarkerRef.current.getElement();
          const cardEl = rootEl?.querySelector(".gps-dest-card");
          const labelEl = rootEl?.querySelector(".gps-dest-label");
          rootEl?.classList.toggle("is-near-truck", nearOrAtDest);
          if (cardEl) cardEl.classList.toggle("is-delivered", atCompletedEnd);
          if (labelEl) labelEl.textContent = destText;
        }
      } else if (destMarkerRef.current) {
        destMarkerRef.current.remove();
        destMarkerRef.current = null;
        lastDestPinKeyRef.current = "";
      }

      // Compute stabilized heading (15-20m span, <3km/h stop guard, >=150° 2-pt glitch filter)
      const nextHeadingState = evaluateStabilizedHeading(rawPts, safeIdx, headingStateRef.current, {
        tipCoord: customCoord,
        replaySegNextIdx: replayMeta?.replaySegNextIdx ?? null,
      });
      headingStateRef.current = nextHeadingState;
      const targetBearing = nextHeadingState.hasValidHeading ? nextHeadingState.heading : 0;

      const nowMs = Date.now();
      const visualState = resolveTruckVisualState(currentPt, isCompleted, atCompletedEnd, nowMs);
      lastTruckVisualStateRef.current = visualState;
      const updatedText = buildUpdatedTimeText(currentPt, nowMs);
      const lastSeenShort = currentPt?.time ? formatRelativePing(currentPt.time, nowMs) : "";

      // Rule #10: Update camera FIRST, then truck, inside the exact same RAF tick
      if (hasFittedInitialBoundsRef.current && followVehicleRef.current) {
        const curZoom = map.getZoom?.() ?? 12;
        if (!isCompleted) {
          applyMapPaddingIfNeeded(map, visibleMapPadding);
          const nextZoom = curZoom < 7 ? 11 : curZoom;
          markProgrammaticMove(map, prefersReducedMotion ? 100 : 450);
          const centered = offsetCenterForPadding(targetLat, targetLng, nextZoom, visibleMapPadding);
          if (nextZoom !== curZoom) {
            map.moveCamera({ center: centered, zoom: nextZoom });
          } else {
            map.panTo(centered);
          }
        } else if (
          replayMeta?.dtSec > 0 &&
          !atCompletedEnd &&
          !replayMeta?.isPlaybackEnd &&
          debugTogglesRef.current.cameraFollow &&
          !isInitialPlayTransitionRef.current &&
          !isProgrammaticMoveRef.current
        ) {
          const curCenter = map.getCenter?.();
          const step = stepPlaybackCamera({
            camLng: cameraFollowRef.current.lng,
            camLat: cameraFollowRef.current.lat,
            targetLng,
            targetLat,
            dtSec: replayMeta.dtSec,
            speed: replayMeta.speed || 1,
            zoom: curZoom,
            prefersReducedMotion,
            centerLng: curCenter?.lng?.(),
            centerLat: curCenter?.lat?.(),
            projectFn: ([lng, lat]) => projectLngLatMercator(lng, lat, curZoom),
            unprojectFn: ([x, y]) => unprojectMercatorPx(x, y, curZoom),
          });
          cameraFollowRef.current = { lng: step.nextCamLng, lat: step.nextCamLat };
          if (step.skippedSubPixel && debugCountersRef.current) {
            debugCountersRef.current.skippedSubPixelMoves += 1;
          }
          if (step.moved && step.centerToSet) {
            const padded = offsetCenterForPadding(
              step.centerToSet[1],
              step.centerToSet[0],
              curZoom,
              visibleMapPadding
            );
            map.moveCamera({ center: padded });
          }
        }
      }

      if (!truckMarkerOverlayRef.current) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gps-marker-truck";
        btn.innerHTML = `
          <span class="truck-zoom-shell">
            <span class="truck-glow-aura" aria-hidden="true"></span>
            <span class="truck-pulse-ring" aria-hidden="true"></span>
            <span class="truck-rotator" aria-hidden="true">
              <span class="truck-headlight-cone"></span>
              <span class="truck-svg-host">${TRUCK_TOP_DOWN_SVG}</span>
            </span>
          </span>
          <span class="truck-last-seen-label" aria-hidden="true"></span>
          <span class="truck-tooltip" role="tooltip">
            <span class="truck-tooltip-veh"></span>
            <span class="truck-tooltip-time"></span>
          </span>
        `;

        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const willOpen = !btn.classList.contains("is-tooltip-open");
          btn.classList.toggle("is-tooltip-open", willOpen);
          if (tooltipTimerRef.current) {
            clearTimeout(tooltipTimerRef.current);
            tooltipTimerRef.current = null;
          }
          if (willOpen) {
            tooltipTimerRef.current = setTimeout(() => {
              btn.classList.remove("is-tooltip-open");
              tooltipTimerRef.current = null;
            }, 4500);
          }
          if (isPhonePortraitRef.current && sheetSnapRef.current === "peek") {
            commitSheetSnapRef.current("half");
          }
        });

        truckOverlayElRef.current = btn;
        truckMarkerOverlayRef.current = createGoogleHtmlMarker(gMaps, map, {
          element: btn,
          lat: targetLat,
          lng: targetLng,
          anchor: "center",
          zIndex: 25,
        });

        applyTruckMarkerAppearance(btn, {
          visualState,
          vehicleText: vehicleNoRef.current,
          updatedText,
          lastSeenShort,
          hasValidHeading: nextHeadingState.hasValidHeading,
        });
        animateTruckTo(
          targetLng,
          targetLat,
          targetBearing,
          0,
          null,
          nextHeadingState.hasValidHeading
        );
      } else {
        const el = truckOverlayElRef.current;
        if (el && el.style.display !== "flex") el.style.display = "flex";
        applyTruckMarkerAppearance(el, {
          visualState,
          vehicleText: vehicleNoRef.current,
          updatedText,
          lastSeenShort,
          hasValidHeading: nextHeadingState.hasValidHeading,
        });
        animateTruckTo(
          targetLng,
          targetLat,
          targetBearing,
          atCompletedEnd ? 0 : durationMs,
          atCompletedEnd ? null : replayMeta,
          nextHeadingState.hasValidHeading
        );
      }

      if (!hasFittedInitialBoundsRef.current) {
        hasFittedInitialBoundsRef.current = true;
        handleFitBounds(0);
      }
    },
    [
      isCompleted,
      originLabel,
      destLabel,
      applyMapPaddingIfNeeded,
      markProgrammaticMove,
      animateTruckTo,
      handleFitBounds,
      prefersReducedMotion,
      visibleMapPadding,
    ]
  );

  // Sync ref wrapper for playback hook reset callbacks
  const replayHookApiRef = useRef({ resetReplayForNewLoad: null, syncCompletedEnd: null });

  const {
    loading,
    errorMsg,
    streamStatus,
    points,
    replayLookup,
    historySummary,
    trackingHistory,
    tripWindow,
    liveSnapshot,
    pingNowMs,
    retryLoad,
  } = useGpsStream({
    open,
    row,
    vehicleNo,
    rowGpsImei,
    isCompleted,
    mapRef,
    mapReadyRef,
    pointsRef,
    displayPointsRef,
    displayLodsRef,
    hasFittedInitialBoundsRef,
    syncRouteLayers,
    updateMarkersDirect,
    prefersReducedMotion,
    onResetPlaybackForLoad: () => replayHookApiRef.current.resetReplayForNewLoad?.(),
    onCompletedHistoryLoaded: (pts, loadedLookup) =>
      replayHookApiRef.current.syncCompletedEnd?.(pts, loadedLookup),
    onResetTruckAnimation: resetTruckAnimation,
  });

  replayLookupRef.current = replayLookup;

  const {
    playbackIdx,
    isPlaying,
    setIsPlaying,
    playbackSpeed,
    setPlaybackSpeed,
    preparePlaybackFromIndex,
    handlePlayToggle,
    handleSeek,
    handleReset,
    resetReplayForNewLoad,
    syncCompletedEnd,
  } = useReplayClock({
    isCompleted,
    points,
    replayLookup,
    mapReady,
    mapRef,
    mapReadyRef,
    displayPointsRef,
    activeLodMetaRef,
    syncedRoutePointsRef,
    truckAnimStateRef,
    syncRouteLayers,
    syncCompletedRouteProgress,
    updateMarkersDirect,
  });

  isPlayingRef.current = isPlaying;
  replayHookApiRef.current = { resetReplayForNewLoad, syncCompletedEnd };

  const isImeiMissingError = /no gps device|imei.*not found|not linked|missing.*imei/i.test(
    errorMsg || ""
  );
  const hasNoGpsImei = gpsNotLinked || isImeiMissingError;
  const hasTelemetryPoints = isCompleted ? points.length > 0 : (liveSnapshot?.count ?? 0) > 0;
  // Do not load or render Google Maps if GPS IMEI is missing/not linked or no GPS points exist
  const shouldRenderMap = Boolean(
    open && !hasNoGpsImei && !errorMsg && !loading && hasTelemetryPoints
  );

  useEffect(() => {
    playbackIdxForStyleRef.current = playbackIdx;
  }, [playbackIdx]);

  // Initialize Google Maps only when GPS IMEI & route telemetry are available + clean up on close/unmount
  useEffect(() => {
    if (!open || !mapContainerEl || !shouldRenderMap) return undefined;

    let cancelled = false;
    let resizeObserver = null;
    let detachInstrument = null;
    const listeners = [];

    const handleVisibilityChange = () => {
      const anim = truckAnimStateRef.current;
      if (document.hidden) {
        if (anim.rafId) {
          cancelAnimationFrame(anim.rafId);
          anim.rafId = null;
        }
      } else if (
        truckOverlayElRef.current &&
        anim.targetLng != null &&
        anim.targetLat != null &&
        (anim.lng !== anim.targetLng || anim.lat !== anim.targetLat)
      ) {
        anim.lng = anim.targetLng;
        anim.lat = anim.targetLat;
        anim.bearing = anim.targetBearing;
        syncTruckOverlayProjection(mapRef.current, anim.targetBearing);
      }
    };

    const checkHudOverlapAndResize = (isFromObserver = false) => {
      if (isFromObserver === true && debugCountersRef.current) {
        debugCountersRef.current.resizeObserverCallbacks += 1;
      }
      const rect = mapContainerEl.getBoundingClientRect();
      const curW = Math.round(rect.width * 10) / 10;
      const curH = Math.round(rect.height * 10) / 10;
      const prev = lastStageSizeRef.current;
      const deltaPx = Math.max(Math.abs(curW - prev.w), Math.abs(curH - prev.h));

      if (deltaPx > 1 && debugTogglesRef.current.resizeObserverResize) {
        lastStageSizeRef.current = { w: curW, h: curH };
        if (resizeRafRef.current) cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = requestAnimationFrame(() => {
          resizeRafRef.current = null;
          if (mapRef.current && googleMapsApiRef.current) {
            googleMapsApiRef.current.event.trigger(mapRef.current, "resize");
          }
        });
      }

      const stageW = mapContainerEl.clientWidth || 0;
      const hudW = hudPillRef.current?.offsetWidth || 0;
      const controlsW = isPhoneAny ? 56 : 50;
      setIsHudColliding(stageW > 0 && (stageW < 340 || hudW + controlsW + 32 > stageW));
    };

    currentStyleRef.current = mapStyle;
    isInitialStyleMountRef.current = true;
    setMapError("");

    const unsubAuth = subscribeGoogleMapsAuthError((authMsg) => {
      if (!cancelled) {
        setMapError(authMsg);
        setMapReady(true);
      }
    });

    loadGoogleMapsApi(process.env.REACT_APP_GOOGLE_MAPS_API_KEY)
      .then((gMaps) => {
        if (cancelled || !mapContainerEl) return;

        googleMapsApiRef.current = gMaps;
        const map = new gMaps.Map(mapContainerEl, {
          center: { lat: 20.5937, lng: 78.9629 },
          zoom: 5,
          ...getGoogleMapOptionsForStyle(currentStyleRef.current),
          disableDefaultUI: true,
          gestureHandling: "greedy",
          keyboardShortcuts: true,
          clickableIcons: false,
          fullscreenControl: false,
          streetViewControl: false,
          mapTypeControl: false,
          zoomControl: false,
        });

        infoWindowRef.current = new gMaps.InfoWindow();
        mapRef.current = map;
        detachInstrument = debugEnabled
          ? attachMapDebugInstrument(map, debugCountersRef)
          : null;

        const rect = mapContainerEl.getBoundingClientRect();
        lastStageSizeRef.current = { w: rect.width || 0, h: rect.height || 0 };
        appliedPaddingKeyRef.current = "";
        syncedRoutePointsRef.current = null;
        applyMapPaddingIfNeeded(map, visibleMapPadding);
        mapReadyRef.current = true;

        if (pointsRef.current.length > 0) {
          const targetIdx = isCompleted
            ? playbackIdxForStyleRef.current
            : Math.max(0, pointsRef.current.length - 1);
          syncRouteLayers(
            map,
            pointsRef.current,
            displayPointsRef.current,
            targetIdx,
            true
          );
          updateMarkersDirect(map, pointsRef.current, targetIdx, 0);
        }

        listeners.push(
          map.addListener("dragstart", () => {
            if (!isProgrammaticMoveRef.current) {
              cameraFollowRef.current = { lng: null, lat: null };
              setFollowVehicle(false);
            }
          }),
          map.addListener("zoom_changed", () => {
            syncTruckOverlayProjection(map);
          }),
          map.addListener("idle", () => {
            if (
              !isCompleted ||
              !mapReadyRef.current ||
              pointsRef.current.length === 0 ||
              isPlayingRef.current ||
              !debugTogglesRef.current.lodSwitching ||
              isProgrammaticMoveRef.current
            ) {
              return;
            }
            const nextTier = getLodTierForZoom(
              map.getZoom?.() ?? 10,
              activeLodTierRef.current
            );
            if (nextTier !== activeLodTierRef.current) {
              syncRouteLayers(
                map,
                pointsRef.current,
                displayPointsRef.current,
                playbackIdxForStyleRef.current,
                true
              );
            }
          }),
          map.addListener("click", () => {
            const el = truckOverlayElRef.current;
            if (el?.classList.contains("is-tooltip-open")) {
              el.classList.remove("is-tooltip-open");
            }
            infoWindowRef.current?.close?.();
            if (tooltipTimerRef.current) {
              clearTimeout(tooltipTimerRef.current);
              tooltipTimerRef.current = null;
            }
          })
        );

        document.addEventListener("visibilitychange", handleVisibilityChange);

        if (typeof ResizeObserver !== "undefined") {
          resizeObserver = new ResizeObserver(() => checkHudOverlapAndResize(true));
          resizeObserver.observe(mapContainerEl);
        }
        checkHudOverlapAndResize(false);

        setMapReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        setMapError(err?.message || "Failed to load Google Maps.");
        setMapReady(true);
      });

    return () => {
      cancelled = true;
      unsubAuth();
      if (resizeRafRef.current) {
        cancelAnimationFrame(resizeRafRef.current);
        resizeRafRef.current = null;
      }
      detachInstrument?.();
      resizeObserver?.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      listeners.forEach((l) => l?.remove?.());
      mapReadyRef.current = false;
      setMapReady(false);
      setMapError("");
      resetTruckAnimation();
      clearRouteOverlays();
      infoWindowRef.current?.close?.();
      infoWindowRef.current = null;
      originMarkerRef.current?.remove?.();
      destMarkerRef.current?.remove?.();
      truckMarkerOverlayRef.current?.remove?.();
      originMarkerRef.current = null;
      destMarkerRef.current = null;
      truckMarkerOverlayRef.current = null;
      truckOverlayElRef.current = null;
      if (mapRef.current && googleMapsApiRef.current?.event) {
        googleMapsApiRef.current.event.clearInstanceListeners(mapRef.current);
      }
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mapContainerEl, shouldRenderMap]);

  // Switch Google Map style (Day / Dusk / Satellite) instantaneously without tearing down polylines or state
  useEffect(() => {
    if (isInitialStyleMountRef.current) {
      isInitialStyleMountRef.current = false;
      return;
    }
    const map = mapRef.current;
    if (!map) return;

    currentStyleRef.current = mapStyle;
    map.setOptions(getGoogleMapOptionsForStyle(mapStyle));
  }, [mapStyle]);

  // Map follows the sheet ONLY on snap, viewport breakpoint, orientation, or fullscreen changes (never on Play/Pause!)
  useEffect(() => {
    const map = mapRef.current;
    const gMaps = googleMapsApiRef.current;
    if (!map || !gMaps || !open) return undefined;

    const syncMapToVisibleArea = () => {
      const m = mapRef.current;
      if (!m || !googleMapsApiRef.current) return;

      if (mapContainerEl) {
        const rect = mapContainerEl.getBoundingClientRect();
        const curW = Math.round(rect.width * 10) / 10;
        const curH = Math.round(rect.height * 10) / 10;
        const prev = lastStageSizeRef.current;
        if (Math.abs(curW - prev.w) > 1 || Math.abs(curH - prev.h) > 1) {
          lastStageSizeRef.current = { w: curW, h: curH };
          googleMapsApiRef.current.event.trigger(m, "resize");
        }
      }
      applyMapPaddingIfNeeded(m, visibleMapPadding);

      const pts = pointsRef.current;
      if (!hasFittedInitialBoundsRef.current || pts.length === 0) return;

      const curZoom = m.getZoom?.() ?? 12;
      if (isCompleted) {
        if (isPlayingRef.current && followVehicleRef.current) {
          const idx = Math.min(Math.max(0, playbackIdxForStyleRef.current), pts.length - 1);
          const curPt = pts[idx];
          if (curPt) {
            markProgrammaticMove(m, 380);
            m.panTo(offsetCenterForPadding(curPt.lat, curPt.lng, curZoom, visibleMapPadding));
          }
        } else if (!isPlayingRef.current) {
          handleFitBounds(prefersReducedMotion ? 0 : 280);
        }
      } else if (followVehicleRef.current) {
        const tip = pts[pts.length - 1];
        if (tip) {
          markProgrammaticMove(m, 380);
          m.panTo(offsetCenterForPadding(tip.lat, tip.lng, curZoom, visibleMapPadding));
        }
      } else {
        handleFitBounds(prefersReducedMotion ? 0 : 280);
      }
    };

    const delayMs = prefersReducedMotion ? 20 : 270;
    const t = setTimeout(syncMapToVisibleArea, delayMs);
    window.addEventListener("orientationchange", syncMapToVisibleArea);
    window.addEventListener("resize", syncMapToVisibleArea);

    return () => {
      clearTimeout(t);
      window.removeEventListener("orientationchange", syncMapToVisibleArea);
      window.removeEventListener("resize", syncMapToVisibleArea);
    };
  }, [
    open,
    mapContainerEl,
    sheetSnap,
    isPhonePortrait,
    isPhoneLandscape,
    isTablet,
    isFullscreen,
    visibleMapPadding,
    applyMapPaddingIfNeeded,
    markProgrammaticMove,
    handleFitBounds,
    isCompleted,
    prefersReducedMotion,
  ]);

  // Dev-only (?gpsDebug=1) 1-second counters + bounding-rect delta monitor
  useEffect(() => {
    if (!open || !debugEnabled) return undefined;
    let baselineRect = mapContainerEl ? mapContainerEl.getBoundingClientRect() : null;
    const intervalId = setInterval(() => {
      const c = debugCountersRef.current;
      let rectStr = "0x0";
      let sizeDeltaPx = 0;
      if (mapContainerEl) {
        const r = mapContainerEl.getBoundingClientRect();
        rectStr = `${Math.round(r.width)}x${Math.round(r.height)}`;
        if (baselineRect) {
          sizeDeltaPx = Math.round(
            Math.max(
              Math.abs(r.width - baselineRect.width),
              Math.abs(r.height - baselineRect.height)
            )
          );
        }
        baselineRect = r;
      }
      const snap = { ...c, rectStr, sizeDeltaPx };
      debugCountersRef.current = createDebugCounters();
      setDebugSnapshot(snap);
      if (sizeDeltaPx > 1 || isPlayingRef.current) {
        console.info("[GPS Debug /s]", snap);
      }
    }, 1000);
    return () => clearInterval(intervalId);
  }, [open, debugEnabled, mapContainerEl]);

  const handleDebugToggle = useCallback((key, nextVal) => {
    setDebugToggles((prev) => {
      const next = { ...prev, [key]: nextVal };
      debugTogglesRef.current = next;
      return next;
    });
  }, []);

  // Analytics derived via useMemo
  const completedSnapshot = useMemo(() => {
    if (!isCompleted) return null;
    return buildCompletedSnapshot(points, historySummary);
  }, [isCompleted, points, historySummary]);

  const activeSnapshot = useMemo(
    () => (isCompleted ? completedSnapshot : liveSnapshot),
    [isCompleted, completedSnapshot, liveSnapshot]
  );

  const displayCount = activeSnapshot?.count ?? 0;
  const computedDistanceKm = activeSnapshot?.distanceKm ?? null;
  const tripAnalytics = useMemo(
    () =>
      activeSnapshot?.analytics || {
        driveMin: 0,
        idleMin: 0,
        stopMin: 0,
        avgSpeed: 0,
        maxSpeed: 0,
      },
    [activeSnapshot]
  );
  const longHalts = useMemo(() => activeSnapshot?.longHalts || [], [activeSnapshot]);
  const shortStops = useMemo(() => activeSnapshot?.shortStops || [], [activeSnapshot]);
  const overspeedCount = activeSnapshot?.overspeedCount ?? 0;
  const latestPoint = activeSnapshot?.latestPoint || null;

  const totalDurationMin = useMemo(
    () =>
      Math.max(
        0,
        (tripAnalytics.driveMin || 0) +
          (tripAnalytics.idleMin || 0) +
          (tripAnalytics.stopMin || 0)
      ),
    [tripAnalytics]
  );

  const breakdownPcts = useMemo(() => {
    const total = totalDurationMin || 1;
    return {
      moving: Math.round(((tripAnalytics.driveMin || 0) / total) * 100),
      idle: Math.round(((tripAnalytics.idleMin || 0) / total) * 100),
      parked: Math.round(((tripAnalytics.stopMin || 0) / total) * 100),
    };
  }, [tripAnalytics, totalDurationMin]);

  const activePoint = useMemo(() => {
    if (!isCompleted) return liveSnapshot.latestPoint;
    if (points.length === 0) return null;
    const safeIdx = Math.min(Math.max(0, playbackIdx), points.length - 1);
    return points[safeIdx];
  }, [isCompleted, liveSnapshot.latestPoint, points, playbackIdx]);

  // Reverse geocoding (current position & long halts), forward geocoding (goods_delivery), and Directions remaining road distance
  const {
    getPlaceLabel,
    hasPlaceName,
    destCoords,
    destLookupFailed,
    remainingRoadKm,
  } = useMapboxPlaces({
    open,
    isCompleted,
    activePoint,
    latestPoint,
    longHalts,
    shouldResolveHalts: !isPhonePortrait || sheetSnap !== "peek",
    visibleHaltLimit: 5,
    goodsDelivery: row?.goods_delivery,
    accessToken: process.env.REACT_APP_MAPBOX_ACCESS_TOKEN,
    mapReady,
  });

  const currentPlaceLabel = useMemo(() => {
    if (!latestPoint || latestPoint.lat == null || latestPoint.lng == null) return "";
    return getPlaceLabel(latestPoint.lat, latestPoint.lng, hasPlaceName(latestPoint.lat, latestPoint.lng));
  }, [latestPoint, getPlaceLabel, hasPlaceName]);

  // Progress % and Truck-Speed-Based ETA
  const progressAndEta = useMemo(() => {
    if (isCompleted || !destCoords || destLookupFailed || remainingRoadKm == null) {
      return null;
    }
    const traveled = computedDistanceKm ?? 0;
    const totalEst = traveled + remainingRoadKm;
    const pct = totalEst > 0 ? Math.min(99, Math.max(1, Math.round((traveled / totalEst) * 100))) : null;
    if (pct == null) return null;

    const stoppedMin =
      activeSnapshot?.currentStoppedSinceMs != null
        ? (pingNowMs - activeSnapshot.currentStoppedSinceMs) / 60000
        : 0;

    let etaStatus = null;
    let etaText = "";
    let comparisonText = "";

    if (stoppedMin > ETA_STOP_HIDE_MINUTES) {
      etaStatus = "stopped";
      etaText = GPS_STRINGS.progress.etaPausedStopped;
    } else if ((tripAnalytics.avgSpeed || 0) >= 5) {
      const hoursLeft = remainingRoadKm / tripAnalytics.avgSpeed;
      const etaDate = new Date(pingNowMs + hoursLeft * 3600000);
      etaStatus = "eta";
      etaText = GPS_STRINGS.progress.estimatedArrival(formatEtaLabelIST(etaDate, pingNowMs));

      const rawPlanned =
        row?.expected_delivery || row?.planned_delivery || row?.expected_arrival;
      const plannedDate = parseFlexibleDateTime(rawPlanned);
      if (plannedDate) {
        const diffMin = Math.round((etaDate.getTime() - plannedDate.getTime()) / 60000);
        comparisonText =
          diffMin <= 15 ? "On time" : `Delayed by ${formatDurationMinutes(diffMin)}`;
      }
    }

    return {
      pct,
      remainingRoadKm,
      etaStatus,
      etaText,
      comparisonText,
    };
  }, [
    isCompleted,
    destCoords,
    destLookupFailed,
    remainingRoadKm,
    computedDistanceKm,
    activeSnapshot,
    pingNowMs,
    tripAnalytics.avgSpeed,
    row,
  ]);

  const pingAgeMs = useMemo(() => {
    if (isCompleted || loading || !latestPoint?.time) return 0;
    const ts = new Date(latestPoint.time).getTime();
    return isNaN(ts) ? 0 : Math.max(0, pingNowMs - ts);
  }, [isCompleted, loading, latestPoint, pingNowMs]);

  const isNoSignal =
    !isCompleted && !loading && Boolean(latestPoint?.time) && pingAgeMs > STALE_NO_SIGNAL_MS;
  const isTrackerOffline =
    !isCompleted && !loading && Boolean(latestPoint?.time) && pingAgeMs > STALE_OFFLINE_MS;

  // Keep live truck state (moving/stopped/no_signal), last-seen pill, and tooltip time synced every 1s
  useEffect(() => {
    if (!open || isCompleted || !latestPoint || !truckOverlayElRef.current) return;
    const el = truckOverlayElRef.current;

    const visualState = resolveTruckVisualState(latestPoint, false, false, pingNowMs);
    lastTruckVisualStateRef.current = visualState;
    applyTruckMarkerAppearance(el, {
      visualState,
      vehicleText: vehicleNo,
      updatedText: buildUpdatedTimeText(latestPoint, pingNowMs),
      lastSeenShort: latestPoint.time ? formatRelativePing(latestPoint.time, pingNowMs) : "",
      hasValidHeading: headingStateRef.current.hasValidHeading,
    });
  }, [open, isCompleted, latestPoint, pingNowMs, vehicleNo]);

  const currentStyleLabel = useMemo(() => {
    if (mapStyle === STREET_STYLE) return "Day";
    if (mapStyle === DUSK_STYLE) return "Dusk";
    if (mapStyle === SATELLITE_STYLE) return "Satellite";
    return "Standard";
  }, [mapStyle]);

  const handleResumeFollow = useCallback(() => {
    followVehicleRef.current = true;
    setFollowVehicle(true);
    const pt = !isCompleted ? liveSnapshot.latestPoint : activePoint;
    const map = mapRef.current;
    if (pt && map) {
      cameraFollowRef.current = { lng: pt.lng, lat: pt.lat };
      applyMapPaddingIfNeeded(map, visibleMapPadding);
      const nextZoom = Math.max(getCleanPlayZoom(map.getZoom?.() ?? 12), 13);
      const centered = offsetCenterForPadding(pt.lat, pt.lng, nextZoom, visibleMapPadding);
      markProgrammaticMove(map, 450);
      map.moveCamera({ center: centered, zoom: nextZoom });
    }
  }, [
    isCompleted,
    liveSnapshot.latestPoint,
    activePoint,
    applyMapPaddingIfNeeded,
    markProgrammaticMove,
    visibleMapPadding,
  ]);

  // Rule #6: On Play with Follow, center cleanly at half-step zoom -> wait idle -> start playback clock
  const handlePlayWithFollow = useCallback(() => {
    if (isPlaying) {
      playTransitionCleanupRef.current?.();
      playTransitionCleanupRef.current = null;
      isInitialPlayTransitionRef.current = false;
      isProgrammaticMoveRef.current = false;
      handlePlayToggle();
      return;
    }

    if (pointsRef.current.length <= 1) return;

    playTransitionCleanupRef.current?.();
    playTransitionCleanupRef.current = null;

    followVehicleRef.current = true;
    setFollowVehicle(true);
    const startIdx = preparePlaybackFromIndex();
    const startPt = pointsRef.current[startIdx];
    const map = mapRef.current;
    const gMaps = googleMapsApiRef.current;

    if (!startPt || !map || !gMaps) {
      setIsPlaying(true);
      return;
    }

    cameraFollowRef.current = { lng: startPt.lng, lat: startPt.lat };
    applyMapPaddingIfNeeded(map, visibleMapPadding);
    const curZoom = map.getZoom?.() ?? 12;
    const targetZoom = debugTogglesRef.current.initialPlayZoom
      ? getCleanPlayZoom(curZoom)
      : curZoom;

    const curCenter = map.getCenter?.();
    const startPx = projectLngLatMercator(startPt.lng, startPt.lat, curZoom);
    const midPx = curCenter
      ? projectLngLatMercator(curCenter.lng(), curCenter.lat(), curZoom)
      : startPx;
    const needsMove =
      Math.hypot(startPx.x - midPx.x, startPx.y - midPx.y) > 4 ||
      Math.abs(curZoom - targetZoom) > 0.05;

    const centeredStart = offsetCenterForPadding(
      startPt.lat,
      startPt.lng,
      targetZoom,
      visibleMapPadding
    );

    if (prefersReducedMotion || !needsMove) {
      if (needsMove) {
        isProgrammaticMoveRef.current = true;
        map.moveCamera({ center: centeredStart, zoom: targetZoom });
        isProgrammaticMoveRef.current = false;
      }
      cameraFollowRef.current = { lng: startPt.lng, lat: startPt.lat };
      setIsPlaying(true);
      return;
    }

    let settled = false;
    let safetyTimer = null;
    let idleListener = null;
    const finishTransition = () => {
      if (settled) return;
      settled = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      idleListener?.remove?.();
      playTransitionCleanupRef.current = null;
      isInitialPlayTransitionRef.current = false;
      isProgrammaticMoveRef.current = false;
      cameraFollowRef.current = { lng: startPt.lng, lat: startPt.lat };
      setIsPlaying(true);
    };

    playTransitionCleanupRef.current = () => {
      settled = true;
      if (safetyTimer) clearTimeout(safetyTimer);
      idleListener?.remove?.();
      isInitialPlayTransitionRef.current = false;
      isProgrammaticMoveRef.current = false;
    };

    isInitialPlayTransitionRef.current = true;
    isProgrammaticMoveRef.current = true;
    idleListener = gMaps.event.addListenerOnce(map, "idle", finishTransition);
    safetyTimer = setTimeout(finishTransition, 350);
    map.moveCamera({ center: centeredStart, zoom: targetZoom });
  }, [
    isPlaying,
    handlePlayToggle,
    preparePlaybackFromIndex,
    setIsPlaying,
    applyMapPaddingIfNeeded,
    visibleMapPadding,
    prefersReducedMotion,
  ]);

  const handleFocusEvent = useCallback(
    (evt) => {
      const map = mapRef.current;
      if (!map || !evt) return;
      setFollowVehicle(false);
      applyMapPaddingIfNeeded(map, visibleMapPadding);
      const targetZoom = 14.5;
      const centered = offsetCenterForPadding(evt.lat, evt.lng, targetZoom, visibleMapPadding);
      markProgrammaticMove(map, 450);
      map.moveCamera({ center: centered, zoom: targetZoom });
    },
    [visibleMapPadding, applyMapPaddingIfNeeded, markProgrammaticMove]
  );

  // Fixed Header Drag Handlers (ONLY the fixed header initiates sheet drag with setPointerCapture)
  const handleSheetHeaderPointerDown = useCallback(
    (e) => {
      if (!isPhonePortrait) return;
      if (e.button && e.button !== 0) return;

      const el = sheetRef.current;
      if (!el) return;

      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture unavailable
      }

      const startY = e.clientY;
      const startTranslateY =
        sheetGeometry.translateForSnap[sheetSnapRef.current] ?? sheetGeometry.yPeek;

      headerDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startY,
        startTranslateY,
        lastY: startY,
        lastTime: performance.now(),
        velocityY: 0,
        moved: 0,
      };
      el.classList.add("is-dragging");
      el.style.transition = "none";
    },
    [isPhonePortrait, sheetGeometry]
  );

  const handleSheetHeaderPointerMove = useCallback(
    (e) => {
      const drag = headerDragRef.current;
      if (!drag.active) return;

      const el = sheetRef.current;
      if (!el) return;

      const curY = e.clientY;
      const now = performance.now();
      const dt = Math.max(1, now - drag.lastTime);
      drag.velocityY = (curY - drag.lastY) / dt; // positive = down, negative = up
      drag.lastY = curY;
      drag.lastTime = now;

      const deltaY = curY - drag.startY;
      drag.moved = Math.max(drag.moved, Math.abs(deltaY));

      const nextTranslateY = Math.max(
        sheetGeometry.yFull,
        Math.min(sheetGeometry.yPeek, drag.startTranslateY + deltaY)
      );
      el.style.transform = `translateY(${nextTranslateY}px)`;
    },
    [sheetGeometry]
  );

  const finishSheetHeaderDrag = useCallback(
    (e, isCancel = false) => {
      const drag = headerDragRef.current;
      if (!drag.active) return;
      drag.active = false;

      try {
        if (drag.pointerId != null && e?.currentTarget?.hasPointerCapture?.(drag.pointerId)) {
          e.currentTarget.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // ignore
      }

      const el = sheetRef.current;
      if (el) {
        el.classList.remove("is-dragging");
        el.style.transition = "";
        el.style.transform = "";
      }

      if (isCancel) return;

      // Tap cycles Peek -> Half -> Full -> Peek
      if (drag.moved <= 6) {
        commitSheetSnap(cycleSnapStep(sheetSnapRef.current));
        return;
      }

      const curSnap = sheetSnapRef.current;
      const deltaY = (e?.clientY ?? drag.lastY) - drag.startY;
      const finalY = Math.max(
        sheetGeometry.yFull,
        Math.min(sheetGeometry.yPeek, drag.startTranslateY + deltaY)
      );

      // Quick flick moves one step by velocity
      if (Math.abs(drag.velocityY) > 0.35) {
        const next = drag.velocityY < 0 ? expandOneStep(curSnap) : collapseOneStep(curSnap);
        commitSheetSnap(next);
        return;
      }

      // Snap to nearest stop
      const stops = [
        { snap: "full", y: sheetGeometry.yFull },
        { snap: "half", y: sheetGeometry.yHalf },
        { snap: "peek", y: sheetGeometry.yPeek },
      ];
      stops.sort((a, b) => Math.abs(a.y - finalY) - Math.abs(b.y - finalY));
      commitSheetSnap(stops[0].snap);
    },
    [sheetGeometry, commitSheetSnap]
  );

  const handleSheetHeaderKeyDown = useCallback(
    (e) => {
      if (e.key === "ArrowUp") {
        e.preventDefault();
        commitSheetSnap(expandOneStep(sheetSnapRef.current));
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        commitSheetSnap(collapseOneStep(sheetSnapRef.current));
      }
    },
    [commitSheetSnap]
  );

  // Body swipe handoff:
  // - In Peek: swiping up on body expands sheet to Half (never scrolls body)
  // - In Half / Full: body scrolls freely; swiping down from scrollTop === 0 collapses one step
  const handleBodyPointerDown = useCallback((e) => {
    if (!isPhonePortrait) return;
    if (
      e.target?.closest?.(
        'button, a, input, select, [role="slider"], [role="button"], [role="switch"], [role="combobox"]'
      )
    ) {
      return;
    }
    const bodyEl = sheetBodyRef.current;
    bodyGestureRef.current = {
      active: true,
      startY: e.clientY,
      startedAtTop: (bodyEl?.scrollTop || 0) <= 0,
      handled: false,
    };
  }, [isPhonePortrait]);

  const handleBodyPointerMove = useCallback(
    (e) => {
      const g = bodyGestureRef.current;
      if (!isPhonePortrait || !g.active || g.handled) return;

      const bodyEl = sheetBodyRef.current;
      const dy = e.clientY - g.startY; // negative = swipe UP, positive = swipe DOWN
      const curSnap = sheetSnapRef.current;

      if (curSnap === "peek") {
        if (dy < -24) {
          g.handled = true;
          commitSheetSnap(expandOneStep(curSnap));
        }
      } else if (g.startedAtTop && (bodyEl?.scrollTop || 0) <= 0 && dy > 32) {
        g.handled = true;
        commitSheetSnap(curSnap === "full" ? "half" : "peek");
      }
    },
    [isPhonePortrait, commitSheetSnap]
  );

  const handleBodyPointerEnd = useCallback(() => {
    bodyGestureRef.current.active = false;
    bodyGestureRef.current.handled = false;
  }, []);

  // Intercept Esc / backdrop close on Phone Portrait: collapse one step first, then close
  const handleDialogClose = useCallback(
    (_, reason) => {
      if (reason === "escapeKeyDown" && isPhonePortrait && sheetSnapRef.current !== "peek") {
        commitSheetSnap(collapseOneStep(sheetSnapRef.current));
        return;
      }
      onClose?.();
    },
    [isPhonePortrait, commitSheetSnap, onClose]
  );

  const handleDialogKeyDown = useCallback(
    (e) => {
      if (e.key === "Escape") {
        if (isPhonePortrait && sheetSnapRef.current !== "peek") {
          e.stopPropagation();
          e.preventDefault();
          commitSheetSnap(collapseOneStep(sheetSnapRef.current));
        }
        return;
      }
      if (e.code === "Space" || e.key === " ") {
        const target = e.target;
        const tag = target?.tagName?.toUpperCase();
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          tag === "BUTTON" ||
          tag === "A" ||
          target?.closest?.(
            '[role="button"], [role="slider"], [role="combobox"], [role="switch"], [role="listbox"]'
          )
        ) {
          return;
        }
        if (isCompleted && points.length > 1) {
          e.preventDefault();
          handlePlayWithFollow();
        }
      }
    },
    [isPhonePortrait, isCompleted, points.length, handlePlayWithFollow, commitSheetSnap]
  );

  const headerChipLabel = isCompleted
    ? GPS_STRINGS.badges.delivered
    : streamStatus === "reconnecting"
      ? GPS_STRINGS.badges.reconnecting
      : isTrackerOffline
        ? GPS_STRINGS.badges.offline
        : isNoSignal
          ? GPS_STRINGS.badges.noSignal
          : GPS_STRINGS.badges.inTransit;

  // Single-line map HUD label (Completed scrubber readout; Phone Live suppresses duplicate pill)
  const showHudPill = Boolean(
    activePoint && !loading && !errorMsg && !gpsNotLinked && (!isPhonePortrait || isCompleted)
  );

  const hudText = useMemo(() => {
    if (!activePoint) return "";
    const shortTime = formatShortDateTimeIST(activePoint.time);
    const spd = activePoint.speed != null ? Math.round(activePoint.speed) : 0;
    if (!isCompleted) {
      return `${shortTime} · ${spd} km/h`;
    }
    return GPS_STRINGS.kpis.atScrubber(shortTime, spd);
  }, [activePoint, isCompleted]);

  // Goods-Owner Progress & ETA Card
  const renderProgressAndEtaCard = () => {
    if (!SHOW_PROGRESS_AND_ETA_CARD || !progressAndEta) return null;
    return (
      <div className="gps-progress-card">
        <Box display="flex" alignItems="center" justifyContent="space-between" gap={1}>
          <Typography variant="caption" fontWeight={800} color="#0f172a" fontSize="0.76rem" noWrap>
            {originLabel}
          </Typography>
          <Typography
            variant="caption"
            fontWeight={700}
            color="#047857"
            fontSize="0.75rem"
            sx={{ flexShrink: 0 }}
          >
            {GPS_STRINGS.progress.summary(progressAndEta.pct, progressAndEta.remainingRoadKm)}
          </Typography>
          <Typography variant="caption" fontWeight={800} color="#0f172a" fontSize="0.76rem" noWrap>
            {destLabel}
          </Typography>
        </Box>

        <div
          className="progress-track"
          role="progressbar"
          aria-valuenow={progressAndEta.pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Trip progress ${progressAndEta.pct}%`}
        >
          <div className="progress-fill" style={{ width: `${progressAndEta.pct}%` }} />
          <span className="progress-dot" style={{ left: `${progressAndEta.pct}%` }} />
        </div>

        {progressAndEta.etaText && (
          <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
            <Typography variant="caption" fontWeight={700} color="#1e293b" fontSize="0.75rem">
              {progressAndEta.etaText}
            </Typography>
            <Box display="flex" alignItems="center" gap={0.6}>
              {progressAndEta.etaStatus === "eta" && (
                <Chip
                  size="small"
                  label={GPS_STRINGS.progress.etaLabel}
                  sx={{
                    height: 20,
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    bgcolor: "#e0f2fe",
                    color: "#0369a1",
                  }}
                />
              )}
              {progressAndEta.comparisonText && (
                <Chip
                  size="small"
                  label={progressAndEta.comparisonText}
                  sx={{
                    height: 20,
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    bgcolor: progressAndEta.comparisonText === "On time" ? "#dcfce7" : "#fef3c7",
                    color: progressAndEta.comparisonText === "On time" ? "#166534" : "#92400e",
                  }}
                />
              )}
            </Box>
          </Box>
        )}
      </div>
    );
  };

  // Shipment & Contact Card (Container, LR, Vehicle, From -> To, Driver + 44px Call button + Copy buttons)
  const renderShipmentCard = () => (
    <div className="gps-shipment-card">
      <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
        <Typography variant="caption" fontWeight={800} color="#0f172a" fontSize="0.75rem">
          {GPS_STRINGS.sheet.shipmentHeading.toUpperCase()}
        </Typography>
        <Typography variant="caption" fontWeight={700} color="#334155" fontSize="0.75rem">
          {GPS_STRINGS.sheet.fromTo(originLabel, destLabel)}
        </Typography>
      </Box>

      <Box display="flex" flexWrap="wrap" gap={0.8}>
        {isPhoneAny && (
          <button
            type="button"
            className="gps-copy-id-btn is-light"
            onClick={() => handleCopyId("vehicle", vehicleNo)}
            aria-label={`Copy vehicle number ${vehicleNo || "N/A"}`}
          >
            <span>{vehicleNo || "N/A"}</span>
            {copiedIdKey === "vehicle" ? (
              <CheckIcon sx={{ fontSize: 14, color: "#047857" }} />
            ) : (
              <CopyIcon sx={{ fontSize: 13, color: "#475569" }} />
            )}
          </button>
        )}
        <button
          type="button"
          className="gps-copy-id-btn is-light"
          onClick={() => handleCopyId("lr", lrNo)}
          aria-label={`Copy LR number ${lrNo}`}
        >
          <span>LR: {lrNo}</span>
          {copiedIdKey === "lr" ? (
            <CheckIcon sx={{ fontSize: 14, color: "#047857" }} />
          ) : (
            <CopyIcon sx={{ fontSize: 13, color: "#475569" }} />
          )}
        </button>
        <button
          type="button"
          className="gps-copy-id-btn is-light"
          onClick={() => handleCopyId("container", containerNo)}
          aria-label={`Copy container number ${containerNo}`}
        >
          <span>Container: {containerNo}</span>
          {copiedIdKey === "container" ? (
            <CheckIcon sx={{ fontSize: 14, color: "#047857" }} />
          ) : (
            <CopyIcon sx={{ fontSize: 13, color: "#475569" }} />
          )}
        </button>
      </Box>

      <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
        <Box display="flex" alignItems="center" gap={0.6} fontSize="0.76rem" color="#0f172a">
          <LocalShippingIcon sx={{ fontSize: 16, color: "#475569" }} />
          <span style={{ fontWeight: 700 }}>{displayDriverName}</span>
        </Box>
        {hasDriverPhone && (
          <Button
            size="small"
            variant="contained"
            color="success"
            component="a"
            href={`tel:${driverPhone}`}
            aria-label={`${GPS_STRINGS.sheet.callDriver} ${driverPhone}`}
            startIcon={<PhoneIcon sx={{ fontSize: 16 }} />}
            sx={{
              minHeight: isPhoneAny ? 44 : 34,
              textTransform: "none",
              fontWeight: 700,
              fontSize: "0.78rem",
              borderRadius: 2,
            }}
          >
            {GPS_STRINGS.sheet.callDriver}
          </Button>
        )}
      </Box>
    </div>
  );

  // Peek Call Driver Action Button (Phone Live Peek)
  const renderPeekDriverAction = () => (
    <div className="gps-action-row">
      {hasDriverPhone ? (
        <Button
          size="small"
          variant="contained"
          color="success"
          component="a"
          href={`tel:${driverPhone}`}
          aria-label={`${GPS_STRINGS.sheet.callDriver} ${driverPhone}`}
          startIcon={<PhoneIcon sx={{ fontSize: 16 }} />}
          className="gps-action-btn"
          sx={{
            textTransform: "none",
            fontWeight: 700,
            fontSize: "0.8rem",
            borderRadius: 2,
            minHeight: 44,
          }}
        >
          {GPS_STRINGS.sheet.callDriver} ({driverPhone})
        </Button>
      ) : (
        <Box
          display="flex"
          alignItems="center"
          gap={0.6}
          sx={{
            px: 1.2,
            py: 0.7,
            minHeight: 44,
            borderRadius: 2,
            bgcolor: "#f1f5f9",
            color: "#475569",
            fontSize: "0.76rem",
            fontWeight: 600,
            flex: "1 1 auto",
          }}
        >
          <LocalShippingIcon sx={{ fontSize: 15 }} />
          <span>{displayDriverName}</span>
        </Box>
      )}
    </div>
  );

  // Main 4 Client KPIs + Small Safety Line
  const renderKpiGrid = () =>
    loading ? (
      <div className="gps-kpi-grid">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="gps-kpi-card">
            <Skeleton variant="text" width="55%" height={14} />
            <Skeleton variant="text" width="75%" height={24} />
          </div>
        ))}
      </div>
    ) : (
      <Box display="flex" flexDirection="column" gap={0.8}>
        <div className="gps-kpi-grid">
          <div className="gps-kpi-card">
            <span className="kpi-label">
              <RouteIcon sx={{ fontSize: 14, color: "#1d4ed8" }} />{" "}
              {GPS_STRINGS.kpis.distanceTravelled}
            </span>
            <span className="kpi-value">
              {computedDistanceKm != null ? `${computedDistanceKm} km` : "—"}
            </span>
          </div>

          <div className="gps-kpi-card">
            <span className="kpi-label">
              <TimeIcon sx={{ fontSize: 14, color: "#047857" }} />{" "}
              {GPS_STRINGS.kpis.timeOnRoad}
            </span>
            <span className="kpi-value">{formatDurationMinutes(totalDurationMin)}</span>
          </div>

          <div className="gps-kpi-card">
            <span className="kpi-label">
              <SpeedIcon sx={{ fontSize: 14, color: "#0369a1" }} />{" "}
              {GPS_STRINGS.kpis.averageSpeed}
            </span>
            <span className="kpi-value">{tripAnalytics.avgSpeed} km/h</span>
          </div>

          <div className="gps-kpi-card">
            <span className="kpi-label">
              <HaltIcon sx={{ fontSize: 14, color: "#b45309" }} />{" "}
              {GPS_STRINGS.kpis.haltsLongOnly}
            </span>
            <span className="kpi-value">{longHalts.length}</span>
            <span className="kpi-sub">{GPS_STRINGS.kpis.haltsSub}</span>
          </div>
        </div>

        <div className="gps-safety-line">
          <SafetyIcon
            sx={{ fontSize: 15, color: overspeedCount > 0 ? "#b45309" : "#047857" }}
          />
          <span>{GPS_STRINGS.kpis.safetyAlerts(overspeedCount)}</span>
        </div>
      </Box>
    );

  // Collapsed "Details" section with plain wording: Moving, Waiting with engine on, Parked
  const renderDetailsBreakdown = () => (
    <div className="gps-events-card">
      <button
        type="button"
        className="gps-events-header"
        aria-expanded={detailsExpanded}
        aria-label={`Toggle ${GPS_STRINGS.details.heading}`}
        onClick={() => setDetailsExpanded((v) => !v)}
      >
        <Typography variant="caption" fontWeight={800} color="#0f172a" fontSize="0.75rem">
          {GPS_STRINGS.details.heading}
        </Typography>
        <Box display="flex" alignItems="center" gap={0.4}>
          <Typography variant="caption" fontSize="0.75rem" color="#475569" fontWeight={600}>
            {detailsExpanded ? "Hide" : "Show"}
          </Typography>
          {detailsExpanded ? (
            <ChevronUpIcon fontSize="small" sx={{ color: "#334155" }} />
          ) : (
            <ChevronDownIcon fontSize="small" sx={{ color: "#334155" }} />
          )}
        </Box>
      </button>

      <Collapse in={detailsExpanded}>
        <div
          className="gps-breakdown-card"
          style={{ border: "none", borderTop: "1px solid #e2e8f0", borderRadius: 0 }}
        >
          <div
            className="stacked-bar-track"
            role="img"
            aria-label={`${GPS_STRINGS.details.moving} ${formatDurationMinutes(
              tripAnalytics.driveMin
            )}, ${GPS_STRINGS.details.waitingEngineOn} ${formatDurationMinutes(
              tripAnalytics.idleMin
            )}, ${GPS_STRINGS.details.parked} ${formatDurationMinutes(tripAnalytics.stopMin)}`}
          >
            <div className="stacked-seg-moving" style={{ width: `${breakdownPcts.moving}%` }} />
            <div className="stacked-seg-idle" style={{ width: `${breakdownPcts.idle}%` }} />
            <div className="stacked-seg-parked" style={{ width: `${breakdownPcts.parked}%` }} />
          </div>

          <div className="stacked-legend">
            <div className="stacked-legend-item">
              <Box display="flex" alignItems="center" gap={0.8}>
                <span className="legend-dot" style={{ background: "#10b981" }} />
                <span>{GPS_STRINGS.details.moving}</span>
              </Box>
              <span>{formatDurationMinutes(tripAnalytics.driveMin)}</span>
            </div>

            <div className="stacked-legend-item">
              <Box display="flex" alignItems="center" gap={0.8}>
                <span className="legend-dot" style={{ background: "#f59e0b" }} />
                <span>{GPS_STRINGS.details.waitingEngineOn}</span>
              </Box>
              <span>{formatDurationMinutes(tripAnalytics.idleMin)}</span>
            </div>

            <div className="stacked-legend-item">
              <Box display="flex" alignItems="center" gap={0.8}>
                <span className="legend-dot" style={{ background: "#64748b" }} />
                <span>{GPS_STRINGS.details.parked}</span>
              </Box>
              <span>{formatDurationMinutes(tripAnalytics.stopMin)}</span>
            </div>
          </div>

          {onOpenTollBooth && (
            <Button
              size="small"
              variant="outlined"
              color="primary"
              onClick={() => {
                onClose();
                onOpenTollBooth(row);
              }}
              startIcon={<PlaceIcon sx={{ fontSize: 16 }} />}
              sx={{
                mt: 0.5,
                textTransform: "none",
                fontWeight: 700,
                fontSize: "0.75rem",
                borderRadius: 2,
                minHeight: isPhoneAny ? 44 : 34,
              }}
            >
              {GPS_STRINGS.sheet.tollBoothBtn}
            </Button>
          )}
        </div>
      </Collapse>
    </div>
  );

  // Collapsed "Technical details" section (hidden entirely unless isAdminOrInternalUser is true)
  const renderAdminTechnicalSection = () => {
    if (!isAdminOrInternalUser) return null;
    const odoStartText =
      activeSnapshot?.startOdometer != null
        ? Math.round(activeSnapshot.startOdometer).toLocaleString("en-IN")
        : null;
    const odoEndText =
      activeSnapshot?.endOdometer != null
        ? Math.round(activeSnapshot.endOdometer).toLocaleString("en-IN")
        : null;

    return (
      <div className="gps-events-card">
        <button
          type="button"
          className="gps-events-header"
          aria-expanded={techExpanded}
          aria-label={`Toggle ${GPS_STRINGS.technical.heading}`}
          onClick={() => setTechExpanded((v) => !v)}
        >
          <Box display="flex" alignItems="center" gap={0.7}>
            <TechIcon sx={{ fontSize: 16, color: "#475569" }} />
            <Typography variant="caption" fontWeight={700} color="#334155" fontSize="0.75rem">
              {GPS_STRINGS.technical.heading}
            </Typography>
          </Box>
          {techExpanded ? (
            <ChevronUpIcon fontSize="small" sx={{ color: "#334155" }} />
          ) : (
            <ChevronDownIcon fontSize="small" sx={{ color: "#334155" }} />
          )}
        </button>

        <Collapse in={techExpanded}>
          <Box
            px={1.5}
            py={1.2}
            bgcolor="#ffffff"
            borderTop="1px solid #e2e8f0"
            display="flex"
            flexDirection="column"
            gap={0.7}
            fontSize="0.75rem"
          >
            {maskedImei && (
              <Box display="flex" justifyContent="space-between">
                <span style={{ color: "#475569", fontWeight: 600 }}>
                  {GPS_STRINGS.technical.imei}:
                </span>
                <span style={{ color: "#0f172a", fontWeight: 700, fontFamily: "monospace" }}>
                  {maskedImei}
                </span>
              </Box>
            )}
            <Box display="flex" justifyContent="space-between">
              <span style={{ color: "#475569", fontWeight: 600 }}>
                {GPS_STRINGS.technical.pointCount}:
              </span>
              <span style={{ color: "#0f172a", fontWeight: 700 }}>{displayCount}</span>
            </Box>
            {odoStartText && odoEndText && (
              <Box display="flex" justifyContent="space-between">
                <span style={{ color: "#475569", fontWeight: 600 }}>
                  {GPS_STRINGS.technical.odometer}:
                </span>
                <span style={{ color: "#0f172a", fontWeight: 700 }}>
                  {odoStartText} → {odoEndText} km
                </span>
              </Box>
            )}
            <Box display="flex" justifyContent="space-between">
              <span style={{ color: "#475569", fontWeight: 600 }}>
                {GPS_STRINGS.technical.mapStyle}:
              </span>
              <span style={{ color: "#0f172a", fontWeight: 700 }}>{currentStyleLabel}</span>
            </Box>
            {isCompleted && tripWindow?.endSource && (
              <Box display="flex" justifyContent="space-between" gap={1}>
                <span style={{ color: "#475569", fontWeight: 600 }}>Trip end source:</span>
                <span style={{ color: "#0f172a", fontWeight: 700, textAlign: "right" }}>
                  {tripWindow.endSource}
                </span>
              </Box>
            )}
          </Box>
        </Collapse>
      </div>
    );
  };

  const phoneSheetTitle = isCompleted
    ? GPS_STRINGS.sheet.titleCompleted
    : GPS_STRINGS.sheet.titleLive;

  return (
    <Dialog
      open={open}
      onClose={handleDialogClose}
      fullScreen={isPhoneAny || isFullscreen}
      maxWidth="xl"
      fullWidth
      aria-labelledby="gps-modal-title"
      aria-describedby="gps-modal-subtitle"
      TransitionProps={{
        onEntered: () => {
          if (mapRef.current && googleMapsApiRef.current?.event) {
            googleMapsApiRef.current.event.trigger(mapRef.current, "resize");
            if (pointsRef.current.length > 0 && !isPlayingRef.current) {
              handleFitBounds(0);
            }
          }
        },
      }}
      PaperProps={{
        onKeyDown: handleDialogKeyDown,
        sx:
          isPhoneAny || isFullscreen
            ? { borderRadius: 0, height: "100dvh", maxHeight: "100dvh", m: 0, overflow: "hidden" }
            : {
                borderRadius: 3,
                height: { sm: "90dvh", lg: "88vh" },
                maxWidth: "1280px",
                overflow: "hidden",
                boxShadow: "0 24px 48px rgba(15, 23, 42, 0.25)",
              },
      }}
    >
      {/* Desktop & Tablet Header ONLY (Removed on Phone for Full-Bleed Map First layout) */}
      {!isPhoneAny && (
        <Box
          sx={{
            bgcolor: "#0f172a",
            color: "#ffffff",
            px: 2.5,
            py: 1.3,
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 1.2,
            flexShrink: 0,
          }}
        >
          <Box display="flex" alignItems="flex-start" gap={1.2} minWidth={0} flex={1}>
            <Box
              sx={{
                width: 38,
                height: 38,
                borderRadius: 2,
                bgcolor: isCompleted
                  ? "rgba(59, 130, 246, 0.22)"
                  : "rgba(16, 185, 129, 0.22)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
                mt: 0.2,
              }}
            >
              <GpsFixedIcon
                sx={{
                  fontSize: 22,
                  color: isCompleted ? "#93c5fd" : "#6ee7b7",
                }}
              />
            </Box>

            <Box minWidth={0} flex={1}>
              <Box display="flex" alignItems="center" gap={1} flexWrap="wrap">
                <button
                  id="gps-modal-title"
                  type="button"
                  className="gps-copy-id-btn is-vehicle"
                  onClick={() => handleCopyId("vehicle", vehicleNo)}
                  aria-label={`Copy vehicle number ${vehicleNo || "N/A"}`}
                  title="Tap to copy vehicle number"
                >
                  <span>{vehicleNo || "N/A"}</span>
                  {copiedIdKey === "vehicle" ? (
                    <CheckIcon sx={{ fontSize: 14, color: "#34d399" }} />
                  ) : (
                    <CopyIcon sx={{ fontSize: 13, opacity: 0.75 }} />
                  )}
                </button>

                <Chip
                  size="small"
                  icon={
                    !isCompleted &&
                    streamStatus !== "reconnecting" &&
                    !isNoSignal &&
                    !isTrackerOffline ? (
                      <span className="gps-live-dot" style={{ marginLeft: 6 }} />
                    ) : undefined
                  }
                  label={headerChipLabel}
                  sx={{
                    height: 24,
                    fontSize: "0.75rem",
                    fontWeight: 700,
                    bgcolor: isCompleted
                      ? "rgba(37, 99, 235, 0.36)"
                      : streamStatus === "reconnecting"
                        ? "rgba(2, 132, 199, 0.36)"
                        : isTrackerOffline
                          ? "rgba(220, 38, 38, 0.38)"
                          : isNoSignal
                            ? "rgba(217, 119, 6, 0.38)"
                            : "rgba(5, 150, 105, 0.38)",
                    color: isCompleted
                      ? "#dbeafe"
                      : streamStatus === "reconnecting"
                        ? "#e0f2fe"
                        : isTrackerOffline
                          ? "#fee2e2"
                          : isNoSignal
                            ? "#fef3c7"
                            : "#d1fae5",
                    border: `1px solid ${
                      isCompleted
                        ? "rgba(147, 197, 253, 0.5)"
                        : streamStatus === "reconnecting"
                          ? "rgba(125, 211, 252, 0.5)"
                          : isTrackerOffline
                            ? "rgba(252, 165, 165, 0.55)"
                            : isNoSignal
                              ? "rgba(253, 224, 71, 0.5)"
                              : "rgba(110, 231, 183, 0.5)"
                    }`,
                  }}
                />
              </Box>

              <Box
                id="gps-modal-subtitle"
                display="flex"
                alignItems="center"
                gap={0.8}
                flexWrap="wrap"
                mt={0.6}
              >
                <button
                  type="button"
                  className="gps-copy-id-btn"
                  onClick={() => handleCopyId("lr", lrNo)}
                  aria-label={`Copy LR number ${lrNo}`}
                >
                  <span>LR: {lrNo}</span>
                  {copiedIdKey === "lr" ? (
                    <CheckIcon sx={{ fontSize: 13, color: "#34d399" }} />
                  ) : (
                    <CopyIcon sx={{ fontSize: 12, opacity: 0.75 }} />
                  )}
                </button>

                <button
                  type="button"
                  className="gps-copy-id-btn"
                  onClick={() => handleCopyId("container", containerNo)}
                  aria-label={`Copy container number ${containerNo}`}
                >
                  <span>Container: {containerNo}</span>
                  {copiedIdKey === "container" ? (
                    <CheckIcon sx={{ fontSize: 13, color: "#34d399" }} />
                  ) : (
                    <CopyIcon sx={{ fontSize: 12, opacity: 0.75 }} />
                  )}
                </button>
              </Box>
            </Box>
          </Box>

          <IconButton
            onClick={onClose}
            size="small"
            aria-label="Close GPS tracking modal"
            sx={{
              color: "#e2e8f0",
              bgcolor: "rgba(255,255,255,0.12)",
              minWidth: 36,
              minHeight: 36,
              "&:hover": { bgcolor: "rgba(255,255,255,0.22)", color: "#ffffff" },
              "&:focus-visible": { outline: "2px solid #93c5fd", outlineOffset: 2 },
            }}
          >
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      )}

      {/* Main Content */}
      <div className="gps-modal-body">
        {/* Map Stage (map canvas & controls omitted when GPS IMEI is missing or no route exists) */}
        <div className="gps-map-stage">
          {shouldRenderMap && (
            <>
              <div
                ref={setMapContainerEl}
                className="gps-map-canvas"
                tabIndex={0}
                role="region"
                aria-label={`Interactive GPS map for vehicle ${vehicleNo || "selected vehicle"}. ${
                  isCompleted ? "Press Space to toggle route replay." : ""
                }`}
              />

              {/* Zone 1: Single-line Bounded HUD (Removed duplicate in Phone Live mode) */}
              {showHudPill && (
                <div
                  className={`gps-map-hud-top-left ${isPhoneAny ? "is-phone-floating" : ""}`}
                >
                  <div ref={hudPillRef} className="gps-glass-pill">
                    <SpeedIcon sx={{ fontSize: 16, color: "#0369a1", flexShrink: 0 }} />
                    <Typography
                      variant="caption"
                      sx={{
                        fontWeight: 700,
                        color: "#0f172a",
                        fontSize: "0.75rem",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {hudText}
                    </Typography>
                  </div>
                </div>
              )}

              {debugEnabled && (
                <GpsDebugOverlay
                  snapshot={debugSnapshot}
                  toggles={debugToggles}
                  onToggle={handleDebugToggle}
                />
              )}

              {/* Zone 2: Control Stack (Below X button on Phone) */}
              <MapControlStack
                currentStyleLabel={currentStyleLabel}
                onCycleStyle={() => {
                  setMapStyle((s) => {
                    const next =
                      s === STREET_STYLE
                        ? DUSK_STYLE
                        : s === DUSK_STYLE
                          ? SATELLITE_STYLE
                          : STREET_STYLE;
                    saveMapStyle(next);
                    return next;
                  });
                }}
                isCompleted={isCompleted}
                isPlaying={isPlaying}
                followVehicle={followVehicle}
                onToggleFollow={() => {
                  if (!isCompleted || isPlaying) {
                    if (followVehicle) {
                      setFollowVehicle(false);
                    } else {
                      handleResumeFollow();
                    }
                  } else if (activePoint && mapRef.current) {
                    const m = mapRef.current;
                    const nextZoom = Math.max(m.getZoom?.() ?? 12, 13);
                    markProgrammaticMove(m, 450);
                    m.moveCamera({
                      center: offsetCenterForPadding(
                        activePoint.lat,
                        activePoint.lng,
                        nextZoom,
                        visibleMapPadding
                      ),
                      zoom: nextZoom,
                    });
                  }
                }}
                displayCount={displayCount}
                onFitBounds={() => {
                  if (isPlaying) setFollowVehicle(false);
                  handleFitBounds(650);
                }}
                isMobile={isPhoneAny}
                isPhonePortrait={isPhonePortrait}
                isFullscreen={isFullscreen}
                onToggleFullscreen={() => setIsFullscreen((f) => !f)}
                onZoomIn={() => {
                  const m = mapRef.current;
                  if (m) m.setZoom((m.getZoom?.() ?? 10) + 1);
                }}
                onZoomOut={() => {
                  const m = mapRef.current;
                  if (m) m.setZoom(Math.max(3, (m.getZoom?.() ?? 10) - 1));
                }}
                isHudColliding={isHudColliding}
              />
            </>
          )}

          {/* Phone Floating Top-Left Chip (Vehicle · Live/Delivered) & Top-Right 44px Close Button */}
          {isPhoneAny && (
            <>
              <button
                id="gps-modal-title"
                type="button"
                className="gps-phone-top-left-chip"
                onClick={() => handleCopyId("vehicle", vehicleNo)}
                aria-label={`Copy vehicle number ${vehicleNo || "N/A"}, status ${headerChipLabel}`}
              >
                <span style={{ fontWeight: 800, fontSize: "0.86rem" }}>
                  {vehicleNo || "N/A"}
                </span>
                <span style={{ opacity: 0.65 }}>·</span>
                {!isCompleted &&
                  streamStatus !== "reconnecting" &&
                  !isNoSignal &&
                  !isTrackerOffline && <span className="gps-live-dot" />}
                <span
                  style={{
                    fontWeight: 700,
                    fontSize: "0.78rem",
                    color: isCompleted ? "#93c5fd" : "#6ee7b7",
                  }}
                >
                  {headerChipLabel}
                </span>
                {copiedIdKey === "vehicle" && (
                  <CheckIcon sx={{ fontSize: 15, color: "#34d399" }} />
                )}
              </button>

              <IconButton
                onClick={onClose}
                aria-label="Close GPS tracking modal"
                className="gps-phone-close-btn"
              >
                <CloseIcon fontSize="small" />
              </IconButton>
            </>
          )}

          {/* Floating Re-center button (Live or Replay when user pans away; hidden in Full sheet snap) */}
          {(!isCompleted || isPlaying) &&
            !followVehicle &&
            displayCount > 0 &&
            !loading &&
            !errorMsg &&
            (!isPhonePortrait || sheetSnap !== "full") && (
              <button
                type="button"
                className="gps-recenter-pill"
                style={
                  isPhonePortrait
                    ? { bottom: `calc(${currentSheetVisibleHeight + 12}px + env(safe-area-inset-bottom, 0px))` }
                    : undefined
                }
                aria-label="Re-center map on live vehicle"
                onClick={handleResumeFollow}
              >
                <FollowIcon sx={{ fontSize: 16 }} />
                <span>Re-center</span>
              </button>
            )}

          {mapError && (
            <Box
              role="alert"
              sx={{
                position: "absolute",
                bottom: isPhonePortrait ? currentSheetVisibleHeight + 12 : 12,
                left: 12,
                zIndex: 25,
                maxWidth: 380,
                bgcolor: "rgba(254, 242, 242, 0.98)",
                border: "1px solid #fca5a5",
                color: "#7f1d1d",
                px: 1.5,
                py: 0.9,
                borderRadius: 2,
                fontSize: "0.78rem",
                fontWeight: 700,
                boxShadow: "0 8px 24px rgba(15, 23, 42, 0.16)",
              }}
            >
              Google Maps notice: {mapError}
            </Box>
          )}

          {/* Loading Shimmer Overlay (under X button) */}
          {(loading || (shouldRenderMap && !mapReady && !mapError)) && (
            <Box
              className="gps-map-shimmer"
              role="status"
              aria-live="polite"
              sx={{
                position: "absolute",
                inset: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 1,
                zIndex: 20,
                p: 3,
              }}
            >
              <Box
                sx={{
                  bgcolor: "rgba(255,255,255,0.94)",
                  backdropFilter: "blur(8px)",
                  px: 2.5,
                  py: 1.4,
                  borderRadius: 2.5,
                  boxShadow: "0 8px 24px rgba(15,23,42,0.12)",
                  display: "flex",
                  alignItems: "center",
                  gap: 1.2,
                }}
              >
                <GpsFixedIcon
                  sx={{
                    fontSize: 20,
                    color: isCompleted ? "#1d4ed8" : "#047857",
                  }}
                />
                <Typography variant="body2" fontWeight={700} color="#0f172a">
                  {GPS_STRINGS.states.loadingMap}
                </Typography>
              </Box>
            </Box>
          )}

          {/* Honest Empty, GPS-Not-Linked, or Retryable Error State (under X button) */}
          {!loading && (hasNoGpsImei || errorMsg || displayCount === 0) && (
            <Box
              role="status"
              sx={{
                position: "absolute",
                inset: 0,
                bgcolor: "rgba(248, 250, 252, 0.94)",
                backdropFilter: "blur(3px)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 22,
                p: 2.5,
              }}
            >
              <Box
                sx={{
                  maxWidth: 420,
                  width: "100%",
                  bgcolor: "#ffffff",
                  borderRadius: 3,
                  border: "1px solid #cbd5e1",
                  p: 3,
                  textAlign: "center",
                  boxShadow: "0 10px 30px rgba(15, 23, 42, 0.08)",
                }}
              >
                <ErrorIcon
                  sx={{
                    fontSize: 40,
                    color: errorMsg && !isImeiMissingError ? "#dc2626" : "#b45309",
                    mb: 1,
                  }}
                />
                <Typography variant="subtitle1" fontWeight={700} color="#0f172a">
                  {gpsNotLinked
                    ? GPS_STRINGS.states.gpsNotLinkedTitle
                    : isImeiMissingError
                      ? GPS_STRINGS.states.gpsImeiNotFoundTitle
                      : errorMsg
                        ? GPS_STRINGS.states.errorTitle
                        : tripWindow?.beforeTelemetryStart
                          ? GPS_STRINGS.states.beforeTelemetryTitle
                          : isCompleted &&
                              tripWindow?.end &&
                              Date.now() - new Date(tripWindow.end).getTime() > 60 * 24 * 60 * 60 * 1000
                            ? GPS_STRINGS.states.noDataRetentionTitle
                            : GPS_STRINGS.states.noDataTitle}
                </Typography>
                <Typography
                  variant="body2"
                  color="#475569"
                  sx={{ mt: 0.8, mb: 2, fontSize: "0.84rem" }}
                >
                  {gpsNotLinked
                    ? GPS_STRINGS.states.gpsNotLinkedBody(row?.branch || "support")
                    : errorMsg
                      ? errorMsg
                      : tripWindow?.beforeTelemetryStart
                        ? GPS_STRINGS.states.beforeTelemetryBody(
                            vehicleNo,
                            formatFullDateIST(tripWindow.start)
                          )
                        : isCompleted &&
                            tripWindow?.end &&
                            Date.now() - new Date(tripWindow.end).getTime() > 60 * 24 * 60 * 60 * 1000
                          ? GPS_STRINGS.states.noDataRetentionBody(
                              vehicleNo,
                              formatShortDateTimeIST(tripWindow.start),
                              `${formatShortDateTimeIST(tripWindow.end)} IST`
                            )
                          : GPS_STRINGS.states.noDataBody(
                              vehicleNo,
                              formatShortDateTimeIST(tripWindow.start),
                              isCompleted ? `${formatShortDateTimeIST(tripWindow.end)} IST` : "now"
                            )}
                </Typography>
                <Box display="flex" alignItems="center" justifyContent="center" gap={1} flexWrap="wrap">
                  {!hasNoGpsImei && !tripWindow?.beforeTelemetryStart && (
                    <Button
                      variant="contained"
                      color="primary"
                      size="small"
                      startIcon={<RetryIcon />}
                      onClick={retryLoad}
                      sx={{ textTransform: "none", fontWeight: 700, borderRadius: 2, minHeight: 44 }}
                    >
                      {GPS_STRINGS.states.retry}
                    </Button>
                  )}
                  {onOpenTollBooth && (
                    <Button
                      variant={
                        hasNoGpsImei || tripWindow?.beforeTelemetryStart
                          ? "contained"
                          : "outlined"
                      }
                      color="success"
                      size="small"
                      startIcon={<PlaceIcon />}
                      onClick={() => {
                        onClose();
                        onOpenTollBooth(row);
                      }}
                      sx={{ textTransform: "none", fontWeight: 700, borderRadius: 2, minHeight: 44 }}
                    >
                      {GPS_STRINGS.sheet.tollBoothBtn}
                    </Button>
                  )}
                </Box>
              </Box>
            </Box>
          )}
        </div>

        {/* Zone 3: Telemetry Panel (Transform Bottom Sheet on Phone Portrait / Side Panel in Phone Landscape / Tablet Dock / Desktop Sidebar) */}
        <div
          ref={sheetRef}
          className="gps-telemetry-panel"
          style={
            isPhonePortrait
              ? { transform: `translateY(${currentTranslateY}px)` }
              : undefined
          }
        >
          {/* Fixed Sheet Header (~48px, never scrolls, initiates drag via pointer capture) */}
          {isPhonePortrait && (
            <button
              type="button"
              className="gps-sheet-header"
              onPointerDown={handleSheetHeaderPointerDown}
              onPointerMove={handleSheetHeaderPointerMove}
              onPointerUp={(e) => finishSheetHeaderDrag(e, false)}
              onPointerCancel={(e) => finishSheetHeaderDrag(e, true)}
              onKeyDown={handleSheetHeaderKeyDown}
              aria-label={`${phoneSheetTitle}. Tap or drag to resize sheet.`}
              aria-expanded={sheetSnap !== "peek"}
            >
              <span className="drawer-grip-bar" aria-hidden="true" />
              <span className="drawer-caption-row">
                <span>{phoneSheetTitle}</span>
                {sheetSnap === "full" ? (
                  <ChevronDownIcon fontSize="small" sx={{ color: "#334155" }} />
                ) : (
                  <ChevronUpIcon fontSize="small" sx={{ color: "#334155" }} />
                )}
              </span>
            </button>
          )}

          {/* Tablet: Completed Replay Controls pinned directly under map */}
          {isTablet && isCompleted && points.length > 1 && (
            <div className="gps-tablet-replay-slot">
              <ReplayControlsDock
                isMobile={false}
                points={points}
                playbackIdx={playbackIdx}
                isPlaying={isPlaying}
                playbackSpeed={playbackSpeed}
                activePoint={activePoint}
                onPlayToggle={handlePlayWithFollow}
                onSeek={handleSeek}
                onSpeedChange={setPlaybackSpeed}
                onReset={handleReset}
              />
            </div>
          )}

          {/* Scrollable Body (scrolls at Half & Full on Phone Portrait; always scrolls in Desktop/Tablet/Phone Landscape) */}
          <div
            ref={sheetBodyRef}
            className={`gps-panel-scroll ${
              isPhonePortrait && sheetSnap === "peek" ? "is-sheet-locked" : ""
            }`}
            style={
              isPhonePortrait && sheetSnap === "half"
                ? { paddingBottom: `${currentTranslateY + 18}px` }
                : undefined
            }
            onPointerDown={handleBodyPointerDown}
            onPointerMove={handleBodyPointerMove}
            onPointerUp={handleBodyPointerEnd}
            onPointerCancel={handleBodyPointerEnd}
          >
            {/* PHONE PORTRAIT (<=600px, height >=500px): 3-snap layout */}
            {isPhonePortrait && (
              <>
                {sheetSnap === "peek" ? (
                  !isCompleted ? (
                    <Box display="flex" flexDirection="column" gap={0.8}>
                      <LiveStatusStrip
                        isCompleted={false}
                        streamStatus={streamStatus}
                        isNoSignal={isNoSignal}
                        isTrackerOffline={isTrackerOffline}
                        latestPoint={latestPoint}
                        stoppedSinceMs={activeSnapshot?.currentStoppedSinceMs}
                        pingNowMs={pingNowMs}
                        followVehicle={followVehicle}
                        onFollowSwitchChange={(checked) =>
                          checked ? handleResumeFollow() : setFollowVehicle(false)
                        }
                        tripWindow={tripWindow}
                        placeName={currentPlaceLabel}
                        showFollowSwitch={false}
                      />
                      {renderPeekDriverAction()}
                    </Box>
                  ) : (
                    <Box display="flex" flexDirection="column" gap={0.6}>
                      <LiveStatusStrip
                        isCompleted
                        streamStatus={streamStatus}
                        isNoSignal={false}
                        isTrackerOffline={false}
                        latestPoint={latestPoint}
                        pingNowMs={pingNowMs}
                        followVehicle={false}
                        tripWindow={tripWindow}
                        showFollowSwitch={false}
                      />

                      <ReplayControlsDock
                        isMobile
                        compactPeek
                        points={points}
                        playbackIdx={playbackIdx}
                        isPlaying={isPlaying}
                        playbackSpeed={playbackSpeed}
                        activePoint={activePoint}
                        onPlayToggle={handlePlayWithFollow}
                        onSeek={handleSeek}
                        onSpeedChange={setPlaybackSpeed}
                        onReset={handleReset}
                      />

                      <div className="gps-peek-chips">
                        <span className="gps-peek-chip">
                          {computedDistanceKm != null ? `${computedDistanceKm} km` : "— km"}
                        </span>
                        <span className="gps-peek-chip">
                          {formatDurationMinutes(totalDurationMin)}
                        </span>
                        <span className="gps-peek-chip">{tripAnalytics.avgSpeed} km/h</span>
                      </div>
                    </Box>
                  )
                ) : (
                  <>
                    <LiveStatusStrip
                      isCompleted={isCompleted}
                      streamStatus={streamStatus}
                      isNoSignal={isNoSignal}
                      isTrackerOffline={isTrackerOffline}
                      latestPoint={latestPoint}
                      stoppedSinceMs={activeSnapshot?.currentStoppedSinceMs}
                      pingNowMs={pingNowMs}
                      followVehicle={followVehicle}
                      onFollowSwitchChange={(checked) =>
                        checked ? handleResumeFollow() : setFollowVehicle(false)
                      }
                      tripWindow={tripWindow}
                      placeName={currentPlaceLabel}
                      showFollowSwitch={false}
                    />

                    {renderProgressAndEtaCard()}

                    {isCompleted && points.length > 1 && (
                      <ReplayControlsDock
                        isMobile
                        points={points}
                        playbackIdx={playbackIdx}
                        isPlaying={isPlaying}
                        playbackSpeed={playbackSpeed}
                        activePoint={activePoint}
                        onPlayToggle={handlePlayWithFollow}
                        onSeek={handleSeek}
                        onSpeedChange={setPlaybackSpeed}
                        onReset={handleReset}
                      />
                    )}

                    {renderShipmentCard()}
                    {renderKpiGrid()}

                    <TripTimeline
                      row={row}
                      isCompleted={isCompleted}
                      snapshot={activeSnapshot}
                      longHalts={longHalts}
                      trackingHistory={trackingHistory}
                      destLabel={destLabel}
                      getPlaceLabel={getPlaceLabel}
                      onFocusCoords={(lat, lng) => handleFocusEvent({ lat, lng })}
                    />

                    {sheetSnap === "full" && (
                      <>
                        {!loading && displayCount > 0 && (
                          <TripEventsList
                            longHalts={longHalts}
                            shortStops={shortStops}
                            expanded={eventsExpanded}
                            onToggleExpanded={() => setEventsExpanded((v) => !v)}
                            onFocusEvent={handleFocusEvent}
                            getPlaceLabel={getPlaceLabel}
                          />
                        )}
                        {!loading && displayCount > 0 && renderDetailsBreakdown()}
                        {renderAdminTechnicalSection()}
                      </>
                    )}
                  </>
                )}
              </>
            )}

            {/* PHONE LANDSCAPE (<500px height): Side panel layout */}
            {isPhoneLandscape && (
              <>
                <LiveStatusStrip
                  isCompleted={isCompleted}
                  streamStatus={streamStatus}
                  isNoSignal={isNoSignal}
                  isTrackerOffline={isTrackerOffline}
                  latestPoint={latestPoint}
                  stoppedSinceMs={activeSnapshot?.currentStoppedSinceMs}
                  pingNowMs={pingNowMs}
                  followVehicle={followVehicle}
                  onFollowSwitchChange={(checked) =>
                    checked ? handleResumeFollow() : setFollowVehicle(false)
                  }
                  tripWindow={tripWindow}
                  placeName={currentPlaceLabel}
                />
                {renderProgressAndEtaCard()}
                {renderShipmentCard()}
                {renderKpiGrid()}
                {isCompleted && points.length > 1 && (
                  <ReplayControlsDock
                    isMobile={false}
                    points={points}
                    playbackIdx={playbackIdx}
                    isPlaying={isPlaying}
                    playbackSpeed={playbackSpeed}
                    activePoint={activePoint}
                    onPlayToggle={handlePlayWithFollow}
                    onSeek={handleSeek}
                    onSpeedChange={setPlaybackSpeed}
                    onReset={handleReset}
                  />
                )}
                <TripTimeline
                  row={row}
                  isCompleted={isCompleted}
                  snapshot={activeSnapshot}
                  longHalts={longHalts}
                  trackingHistory={trackingHistory}
                  destLabel={destLabel}
                  getPlaceLabel={getPlaceLabel}
                  onFocusCoords={(lat, lng) => handleFocusEvent({ lat, lng })}
                />
                {!loading && displayCount > 0 && (
                  <TripEventsList
                    longHalts={longHalts}
                    shortStops={shortStops}
                    expanded={eventsExpanded}
                    onToggleExpanded={() => setEventsExpanded((v) => !v)}
                    onFocusEvent={handleFocusEvent}
                    getPlaceLabel={getPlaceLabel}
                  />
                )}
                {!loading && displayCount > 0 && renderDetailsBreakdown()}
                {renderAdminTechnicalSection()}
              </>
            )}

            {/* DESKTOP (>=1025px) & TABLET (601-1024px) */}
            {!isPhoneAny && (
              <>
                <LiveStatusStrip
                  isCompleted={isCompleted}
                  streamStatus={streamStatus}
                  isNoSignal={isNoSignal}
                  isTrackerOffline={isTrackerOffline}
                  latestPoint={latestPoint}
                  stoppedSinceMs={activeSnapshot?.currentStoppedSinceMs}
                  pingNowMs={pingNowMs}
                  followVehicle={followVehicle}
                  onFollowSwitchChange={(checked) =>
                    checked ? handleResumeFollow() : setFollowVehicle(false)
                  }
                  tripWindow={tripWindow}
                  placeName={currentPlaceLabel}
                />

                {renderProgressAndEtaCard()}
                {renderShipmentCard()}
                {renderKpiGrid()}

                {!isTablet && isCompleted && points.length > 1 && (
                  <ReplayControlsDock
                    isMobile={false}
                    points={points}
                    playbackIdx={playbackIdx}
                    isPlaying={isPlaying}
                    playbackSpeed={playbackSpeed}
                    activePoint={activePoint}
                    onPlayToggle={handlePlayWithFollow}
                    onSeek={handleSeek}
                    onSpeedChange={setPlaybackSpeed}
                    onReset={handleReset}
                  />
                )}

                <TripTimeline
                  row={row}
                  isCompleted={isCompleted}
                  snapshot={activeSnapshot}
                  longHalts={longHalts}
                  trackingHistory={trackingHistory}
                  destLabel={destLabel}
                  getPlaceLabel={getPlaceLabel}
                  onFocusCoords={(lat, lng) => handleFocusEvent({ lat, lng })}
                />

                {!loading && displayCount > 0 && (
                  <TripEventsList
                    longHalts={longHalts}
                    shortStops={shortStops}
                    expanded={eventsExpanded}
                    onToggleExpanded={() => setEventsExpanded((v) => !v)}
                    onFocusEvent={handleFocusEvent}
                    getPlaceLabel={getPlaceLabel}
                  />
                )}

                {!loading && displayCount > 0 && renderDetailsBreakdown()}
                {renderAdminTechnicalSection()}
              </>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
