import React, { useState, useEffect, useRef, useMemo, useCallback, useContext } from "react";
// eslint-disable-next-line import/no-webpack-loader-syntax
import mapboxgl from "!mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";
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
  STREET_STYLE,
  DUSK_STYLE,
  SATELLITE_STYLE,
  STANDARD_FALLBACK_STYLE,
  STALE_NO_SIGNAL_MS,
  STALE_OFFLINE_MS,
  ETA_STOP_HIDE_MINUTES,
  TRUCK_MARKER_SVG,
  ROUTE_ARROW_IMAGE_ID,
  getStoredMapStyle,
  saveMapStyle,
  registerRouteArrowImage,
  buildSpeedColoredFeatures,
  computeBearingDeg,
  formatDurationMinutes,
  formatEtaLabelIST,
  formatShortDateTimeIST,
  maskImei,
  parseFlexibleDateTime,
} from "./gps/gpsMath";
import { GPS_STRINGS } from "./gps/gpsStrings";
import { buildCompletedSnapshot } from "./gps/tripAnalytics";
import { useGpsStream } from "./gps/useGpsStream";
import { useReplayClock } from "./gps/useReplayClock";
import { useMapboxPlaces } from "./gps/useMapboxPlaces";
import MapControlStack from "./gps/MapControlStack";
import TripEventsList from "./gps/TripEventsList";
import TripTimeline from "./gps/TripTimeline";
import LiveStatusStrip, { ReplayControlsDock } from "./gps/LiveStatusStrip";

mapboxgl.accessToken = process.env.REACT_APP_MAPBOX_ACCESS_TOKEN;

const SNAP_ORDER = ["peek", "half", "full"];
const PHONE_PEEK_HEIGHT_PX = 166;
const PHONE_TOP_CLEARANCE_PX = 56;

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
  const originLabel = row?.goods_pickup ? String(row.goods_pickup).trim() : "Trip Start";
  const destLabel = row?.goods_delivery ? String(row.goods_delivery).trim() : "Destination";

  // Null GPS_IMEI must never show another vehicle's data; demo fallback allowed only in development with visible DEMO DATA banner
  const DUMMY_GPS_IMEI = "862272087994820";
  const hasRealImei = Boolean(row?.GPS_IMEI && String(row.GPS_IMEI).trim());
  const isDevMode = process.env.NODE_ENV === "development";
  const isUsingDemoImei = !hasRealImei && isDevMode;
  const rowGpsImei = hasRealImei
    ? String(row.GPS_IMEI).trim()
    : isUsingDemoImei
      ? DUMMY_GPS_IMEI
      : "";
  const gpsNotLinked = !rowGpsImei;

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
  const [usingStandardFallback, setUsingStandardFallback] = useState(false);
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
  const truckMarkerRef = useRef(null);
  const hasFittedInitialBoundsRef = useRef(false);
  const pointsRef = useRef([]);
  const displayPointsRef = useRef([]);
  const followVehicleRef = useRef(true);
  const tileLoadedRef = useRef(false);
  const fallbackTimerRef = useRef(null);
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
    rafId: null,
  });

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

  // Android Hardware Back Button (`popstate`) + X cleanup
  useEffect(() => {
    if (!open || !isPhonePortrait || typeof window === "undefined") return undefined;

    if (!pushedHistoryRef.current) {
      window.history.pushState({ gpsModalSheetGuard: true }, "");
      pushedHistoryRef.current = true;
    }

    const handlePopState = () => {
      if (!open) return;
      if (sheetSnapRef.current !== "peek") {
        const nextSnap = collapseOneStep(sheetSnapRef.current);
        commitSheetSnap(nextSnap);
        window.history.pushState({ gpsModalSheetGuard: true }, "");
        pushedHistoryRef.current = true;
      } else {
        pushedHistoryRef.current = false;
        onClose?.();
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
      if (pushedHistoryRef.current) {
        pushedHistoryRef.current = false;
        if (window.history.state?.gpsModalSheetGuard) {
          window.history.back();
        }
      }
    };
  }, [open, isPhonePortrait, commitSheetSnap, onClose]);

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
    truckAnimStateRef.current = {
      lng: null,
      lat: null,
      bearing: 0,
      targetLng: null,
      targetLat: null,
      targetBearing: 0,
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

  const handleFitBounds = useCallback(
    (duration = 650) => {
      const map = mapRef.current;
      const pts =
        displayPointsRef.current.length > 0 ? displayPointsRef.current : pointsRef.current;
      if (!map || pts.length === 0) return;

      map.setPadding(visibleMapPadding);
      const animMs = prefersReducedMotion ? 0 : duration;

      if (pts.length === 1) {
        map.flyTo({
          center: [pts[0].lng, pts[0].lat],
          zoom: 14,
          padding: visibleMapPadding,
          duration: animMs,
        });
        return;
      }

      const bounds = new mapboxgl.LngLatBounds();
      pts.forEach((p) => bounds.extend([p.lng, p.lat]));
      map.fitBounds(bounds, {
        padding: visibleMapPadding,
        maxZoom: 15,
        duration: animMs,
      });
    },
    [visibleMapPadding, prefersReducedMotion]
  );

  // Smooth RAF interpolation for truck glide & rotation
  const animateTruckTo = useCallback(
    (targetLng, targetLat, targetBearing, durationMs = 550) => {
      const marker = truckMarkerRef.current;
      if (!marker) return;

      const state = truckAnimStateRef.current;
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }

      state.targetLng = targetLng;
      state.targetLat = targetLat;
      state.targetBearing = targetBearing;

      const rotatorEl = marker.getElement()?.querySelector(".truck-rotator");
      const effectiveDuration =
        prefersReducedMotion || (typeof document !== "undefined" && document.hidden)
          ? 0
          : durationMs;

      if (state.lng == null || state.lat == null || effectiveDuration <= 0) {
        state.lng = targetLng;
        state.lat = targetLat;
        state.bearing = targetBearing;
        marker.setLngLat([targetLng, targetLat]);
        if (rotatorEl) rotatorEl.style.transform = `rotate(${targetBearing}deg)`;
        return;
      }

      const startLng = state.lng;
      const startLat = state.lat;
      const startBearing = state.bearing ?? targetBearing;
      const deltaBearing = ((targetBearing - startBearing + 540) % 360) - 180;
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

        marker.setLngLat([curLng, curLat]);
        if (rotatorEl) rotatorEl.style.transform = `rotate(${curBearing}deg)`;

        if (t < 1) {
          state.rafId = requestAnimationFrame(step);
        } else {
          state.rafId = null;
        }
      };

      state.rafId = requestAnimationFrame(step);
    },
    [prefersReducedMotion]
  );

  // Sync GeoJSON route sources (high-contrast casing across Day, Dusk & Satellite)
  const syncRouteLayers = useCallback(
    (map, rawPoints = [], simplifiedPoints = [], traveledIndex = 0, force = false) => {
      if (!map || (!force && !map.isStyleLoaded())) return;

      const baseDisplay =
        simplifiedPoints.length > 0
          ? simplifiedPoints
          : rawPoints.map((p, i) => ({ ...p, rawIndex: i }));

      const fullCoords = baseDisplay.map((p) => [p.lng, p.lat]);
      const fullGeoJson = {
        type: "Feature",
        geometry: { type: "LineString", coordinates: fullCoords },
      };

      let traveledPts = [];
      if (rawPoints.length > 0) {
        const clampedIdx = Math.min(Math.max(0, traveledIndex), rawPoints.length - 1);
        traveledPts = baseDisplay.filter((p) => (p.rawIndex ?? 0) <= clampedIdx);
        const tipPt = rawPoints[clampedIdx];
        const lastDisplay = traveledPts[traveledPts.length - 1];
        if (
          tipPt &&
          (!lastDisplay || lastDisplay.lng !== tipPt.lng || lastDisplay.lat !== tipPt.lat)
        ) {
          traveledPts = [...traveledPts, tipPt];
        }
      }

      const traveledGeoJson = buildSpeedColoredFeatures(traveledPts);

      if (!map.getSource("gps-route-full")) {
        map.addSource("gps-route-full", { type: "geojson", data: fullGeoJson });
        map.addLayer({
          id: "gps-route-full-shadow",
          type: "line",
          source: "gps-route-full",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "rgba(15, 23, 42, 0.28)",
            "line-width": 8.5,
          },
        });
        map.addLayer({
          id: "gps-route-full-casing",
          type: "line",
          source: "gps-route-full",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": 6.5,
            "line-opacity": 0.88,
          },
        });
        map.addLayer({
          id: "gps-route-full-line",
          type: "line",
          source: "gps-route-full",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#64748b",
            "line-width": 3,
            "line-dasharray": [2, 1.5],
          },
        });
      } else {
        map.getSource("gps-route-full").setData(fullGeoJson);
      }

      if (!map.getSource("gps-route-traveled")) {
        map.addSource("gps-route-traveled", {
          type: "geojson",
          data: traveledGeoJson,
        });
        map.addLayer({
          id: "gps-route-traveled-shadow",
          type: "line",
          source: "gps-route-traveled",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "rgba(15, 23, 42, 0.42)",
            "line-width": 10.5,
          },
        });
        map.addLayer({
          id: "gps-route-traveled-casing",
          type: "line",
          source: "gps-route-traveled",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": 8,
            "line-opacity": 0.96,
          },
        });
        map.addLayer({
          id: "gps-route-traveled-line",
          type: "line",
          source: "gps-route-traveled",
          layout: { "line-join": "round", "line-cap": "round" },
          paint: {
            "line-color": ["coalesce", ["get", "color"], isCompleted ? "#2563eb" : "#10b981"],
            "line-width": 5,
          },
        });

        registerRouteArrowImage(map);
        if (!map.getLayer("gps-route-arrows") && map.hasImage(ROUTE_ARROW_IMAGE_ID)) {
          map.addLayer({
            id: "gps-route-arrows",
            type: "symbol",
            source: "gps-route-traveled",
            layout: {
              "symbol-placement": "line",
              "symbol-spacing": 85,
              "icon-image": ROUTE_ARROW_IMAGE_ID,
              "icon-size": 0.72,
              "icon-allow-overlap": false,
              "icon-rotation-alignment": "map",
              "icon-keep-upright": false,
            },
          });
        }
      } else {
        map.getSource("gps-route-traveled").setData(traveledGeoJson);
      }
    },
    [isCompleted]
  );

  // Place/update A, B (label above pin, higher z-index, "Delivered" at end; hides truck at end), and truck
  const updateMarkersDirect = useCallback(
    (map, rawPts, idx, durationMs = 550, customCoord = null, customBearing = null) => {
      if (!map || !mapReadyRef.current || rawPts.length === 0) return;

      const firstPt = rawPts[0];
      const lastPt = rawPts[rawPts.length - 1];
      const safeIdx = Math.min(Math.max(0, idx), rawPts.length - 1);
      const atCompletedEnd = isCompleted && safeIdx >= rawPts.length - 1 && !customCoord;

      if (!originMarkerRef.current) {
        const wrap = document.createElement("div");
        wrap.className = "gps-pin-wrap is-origin";
        const badge = document.createElement("span");
        badge.className = "gps-pin-badge";
        badge.textContent = "A";
        const label = document.createElement("span");
        label.className = "gps-pin-label";
        label.textContent = originLabel;
        wrap.appendChild(badge);
        wrap.appendChild(label);

        const marker = new mapboxgl.Marker({ element: wrap, anchor: "bottom" })
          .setLngLat([firstPt.lng, firstPt.lat])
          .setPopup(
            new mapboxgl.Popup({ offset: 22 }).setHTML(
              `<strong>Start: ${originLabel.replace(/</g, "&lt;")}</strong><br/>${formatShortDateTimeIST(firstPt.time)} IST`
            )
          )
          .addTo(map);
        marker.getElement().classList.add("gps-marker-pin-root");
        originMarkerRef.current = marker;
      } else {
        originMarkerRef.current.setLngLat([firstPt.lng, firstPt.lat]);
        const labelEl = originMarkerRef.current.getElement()?.querySelector(".gps-pin-label");
        if (labelEl) labelEl.textContent = originLabel;
      }

      if (isCompleted && rawPts.length > 1) {
        const destText = atCompletedEnd ? `Delivered · ${destLabel}` : destLabel;
        if (!destMarkerRef.current) {
          const stack = document.createElement("div");
          stack.className = "gps-dest-pin-stack";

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

          const marker = new mapboxgl.Marker({ element: stack, anchor: "bottom" })
            .setLngLat([lastPt.lng, lastPt.lat])
            .setPopup(
              new mapboxgl.Popup({ offset: 28 }).setHTML(
                `<strong>Delivered: ${destLabel.replace(/</g, "&lt;")}</strong><br/>${formatShortDateTimeIST(lastPt.time)} IST`
              )
            )
            .addTo(map);
          marker.getElement().classList.add("gps-marker-pin-root");
          destMarkerRef.current = marker;
        } else {
          destMarkerRef.current.setLngLat([lastPt.lng, lastPt.lat]);
          const rootEl = destMarkerRef.current.getElement();
          const cardEl = rootEl?.querySelector(".gps-dest-card");
          const labelEl = rootEl?.querySelector(".gps-dest-label");
          if (cardEl) cardEl.classList.toggle("is-delivered", atCompletedEnd);
          if (labelEl) labelEl.textContent = destText;
        }
      } else if (destMarkerRef.current) {
        destMarkerRef.current.remove();
        destMarkerRef.current = null;
      }

      if (atCompletedEnd) {
        if (truckMarkerRef.current) {
          truckMarkerRef.current.getElement().style.display = "none";
        }
      } else {
        const currentPt = rawPts[safeIdx] || lastPt;
        const targetLng = customCoord ? customCoord[0] : currentPt.lng;
        const targetLat = customCoord ? customCoord[1] : currentPt.lat;

        let targetBearing = customBearing ?? truckAnimStateRef.current.bearing ?? 0;
        if (customBearing == null) {
          for (let i = safeIdx - 1; i >= 0; i--) {
            const prev = rawPts[i];
            if (
              Math.abs(currentPt.lng - prev.lng) > 1e-5 ||
              Math.abs(currentPt.lat - prev.lat) > 1e-5
            ) {
              targetBearing = computeBearingDeg(prev, currentPt);
              break;
            }
          }
        }

        if (!truckMarkerRef.current) {
          const el = document.createElement("div");
          el.className = `gps-marker-truck ${!isCompleted ? "is-live" : ""}`;
          el.innerHTML = `${
            !isCompleted && !prefersReducedMotion
              ? '<span class="truck-pulse-ring"></span><span class="truck-pulse-ring-delayed"></span>'
              : ""
          }<span class="truck-rotator"><span class="truck-badge">${TRUCK_MARKER_SVG}</span></span>`;
          truckMarkerRef.current = new mapboxgl.Marker({ element: el })
            .setLngLat([targetLng, targetLat])
            .addTo(map);
          animateTruckTo(targetLng, targetLat, targetBearing, 0);
        } else {
          truckMarkerRef.current.getElement().style.display = "flex";
          animateTruckTo(targetLng, targetLat, targetBearing, durationMs);
        }

        if (hasFittedInitialBoundsRef.current && !isCompleted && followVehicleRef.current) {
          map.setPadding(visibleMapPadding);
          const currentZoom = map.getZoom();
          map.easeTo({
            center: [targetLng, targetLat],
            ...(currentZoom < 7 ? { zoom: 11 } : {}),
            duration: prefersReducedMotion ? 0 : 650,
          });
        }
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
    hasFittedInitialBoundsRef,
    syncRouteLayers,
    updateMarkersDirect,
    prefersReducedMotion,
    onResetPlaybackForLoad: () => replayHookApiRef.current.resetReplayForNewLoad?.(),
    onCompletedHistoryLoaded: (pts) => replayHookApiRef.current.syncCompletedEnd?.(pts),
    onResetTruckAnimation: resetTruckAnimation,
  });

  const {
    playbackIdx,
    isPlaying,
    playbackSpeed,
    setPlaybackSpeed,
    handlePlayToggle,
    handleSeek,
    handleReset,
    resetReplayForNewLoad,
    syncCompletedEnd,
  } = useReplayClock({
    isCompleted,
    points,
    mapReady,
    mapRef,
    mapReadyRef,
    displayPointsRef,
    truckAnimStateRef,
    syncRouteLayers,
    updateMarkersDirect,
  });

  replayHookApiRef.current = { resetReplayForNewLoad, syncCompletedEnd };

  useEffect(() => {
    playbackIdxForStyleRef.current = playbackIdx;
  }, [playbackIdx]);

  // 5s watchdog for custom novusha styles -> fall back to streets-v12 if 0 base tiles load
  const startTileWatchdog = useCallback((styleUrl) => {
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    tileLoadedRef.current = false;

    if (typeof styleUrl === "string" && styleUrl.includes("styles/novusha/")) {
      fallbackTimerRef.current = setTimeout(() => {
        if (!tileLoadedRef.current && mapRef.current) {
          console.warn(
            "[GPS Map] 0 base tiles loaded within 5s for custom novusha style; falling back to streets-v12."
          );
          setUsingStandardFallback(true);
          setMapStyle(STANDARD_FALLBACK_STYLE);
        }
      }, 5000);
    }
  }, []);

  // Initialize Mapbox once portal DOM container mounts + clean up on close/unmount
  useEffect(() => {
    if (!open || !mapContainerEl) return undefined;

    const token = process.env.REACT_APP_MAPBOX_ACCESS_TOKEN || "";
    const tokenPrefix = token ? `${token.slice(0, 14)}...` : "missing";
    currentStyleRef.current = mapStyle;
    isInitialStyleMountRef.current = true;

    const map = new mapboxgl.Map({
      container: mapContainerEl,
      accessToken: token,
      style: mapStyle,
      center: [78.9629, 20.5937],
      zoom: 4.3,
      attributionControl: false,
    });

    mapRef.current = map;
    startTileWatchdog(mapStyle);

    const rafId = requestAnimationFrame(() => map.resize());
    const animResizeTimer = setTimeout(() => {
      if (mapRef.current) mapRef.current.resize();
    }, 350);

    const handleStyleLoad = () => {
      map.resize();
      map.setPadding(visibleMapPadding);
      mapReadyRef.current = true;
      registerRouteArrowImage(map);
      syncRouteLayers(
        map,
        pointsRef.current,
        displayPointsRef.current,
        isCompleted ? playbackIdxForStyleRef.current : Math.max(0, pointsRef.current.length - 1),
        true
      );
      if (pointsRef.current.length > 0) {
        updateMarkersDirect(
          map,
          pointsRef.current,
          isCompleted ? playbackIdxForStyleRef.current : Math.max(0, pointsRef.current.length - 1),
          0
        );
      }
      setMapError("");
      setMapReady(true);
    };

    const handleSourceData = (e) => {
      if (
        e?.sourceId &&
        !["gps-route-full", "gps-route-traveled"].includes(e.sourceId) &&
        (e.tile || e.isSourceLoaded)
      ) {
        tileLoadedRef.current = true;
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
      }
    };

    const handleMapError = (e) => {
      const msg = e?.error?.message || (typeof e?.error === "string" ? e.error : "");
      const status = e?.error?.status;
      if (msg && msg.toLowerCase().includes("styleimagemissing")) return;

      if (status === 401 || status === 403) {
        setMapError(
          `Mapbox ${status} (${msg || "Forbidden"}) — token (${tokenPrefix}) may be restricted for ${window.location.origin}`
        );
      } else if (msg) {
        setMapError(msg);
      }

      if (
        typeof currentStyleRef.current === "string" &&
        currentStyleRef.current.includes("styles/novusha/") &&
        (status === 404 || msg.toLowerCase().includes("style"))
      ) {
        setUsingStandardFallback(true);
        setMapStyle(STANDARD_FALLBACK_STYLE);
      }
    };

    const handleDragOrZoomStart = (e) => {
      if (e?.originalEvent) setFollowVehicle(false);
    };

    const handleVisibilityChange = () => {
      const anim = truckAnimStateRef.current;
      if (document.hidden) {
        if (anim.rafId) {
          cancelAnimationFrame(anim.rafId);
          anim.rafId = null;
        }
      } else if (
        truckMarkerRef.current &&
        anim.targetLng != null &&
        anim.targetLat != null &&
        (anim.lng !== anim.targetLng || anim.lat !== anim.targetLat)
      ) {
        anim.lng = anim.targetLng;
        anim.lat = anim.targetLat;
        anim.bearing = anim.targetBearing;
        truckMarkerRef.current.setLngLat([anim.targetLng, anim.targetLat]);
        const rotatorEl = truckMarkerRef.current.getElement()?.querySelector(".truck-rotator");
        if (rotatorEl) rotatorEl.style.transform = `rotate(${anim.targetBearing}deg)`;
      }
    };

    const checkHudOverlapAndResize = () => {
      if (mapRef.current) mapRef.current.resize();
      const stageW = mapContainerEl.clientWidth || 0;
      const hudW = hudPillRef.current?.offsetWidth || 0;
      const controlsW = isPhoneAny ? 56 : 50;
      setIsHudColliding(stageW > 0 && (stageW < 340 || hudW + controlsW + 32 > stageW));
    };

    map.on("style.load", handleStyleLoad);
    map.on("sourcedata", handleSourceData);
    map.on("error", handleMapError);
    map.on("dragstart", handleDragOrZoomStart);
    map.on("zoomstart", handleDragOrZoomStart);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    let resizeObserver = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(checkHudOverlapAndResize);
      resizeObserver.observe(mapContainerEl);
    }
    checkHudOverlapAndResize();

    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(animResizeTimer);
      if (fallbackTimerRef.current) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
      resizeObserver?.disconnect();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      map.off("style.load", handleStyleLoad);
      map.off("sourcedata", handleSourceData);
      map.off("error", handleMapError);
      map.off("dragstart", handleDragOrZoomStart);
      map.off("zoomstart", handleDragOrZoomStart);
      mapReadyRef.current = false;
      setMapReady(false);
      setMapError("");
      setUsingStandardFallback(false);
      resetTruckAnimation();
      originMarkerRef.current?.remove();
      destMarkerRef.current?.remove();
      truckMarkerRef.current?.remove();
      originMarkerRef.current = null;
      destMarkerRef.current = null;
      truckMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mapContainerEl]);

  // Switch map style without tearing down modal state
  useEffect(() => {
    if (isInitialStyleMountRef.current) {
      isInitialStyleMountRef.current = false;
      return;
    }
    const map = mapRef.current;
    if (!map) return;

    currentStyleRef.current = mapStyle;
    mapReadyRef.current = false;
    setMapReady(false);
    startTileWatchdog(mapStyle);
    map.setStyle(mapStyle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapStyle]);

  // Map follows the sheet on every snap change, resize, orientationchange, or fullscreen change:
  // Completed => fitBounds in visible area; Live + Follow => easeTo center in visible area.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !open) return undefined;

    const syncMapToVisibleArea = () => {
      if (!mapRef.current) return;
      mapRef.current.resize();
      mapRef.current.setPadding(visibleMapPadding);

      const pts = pointsRef.current;
      if (!hasFittedInitialBoundsRef.current || pts.length === 0) return;

      if (isCompleted) {
        if (!isPlaying) {
          handleFitBounds(prefersReducedMotion ? 0 : 280);
        }
      } else if (followVehicleRef.current) {
        const tip = pts[pts.length - 1];
        if (tip) {
          mapRef.current.easeTo({
            center: [tip.lng, tip.lat],
            duration: prefersReducedMotion ? 0 : 280,
          });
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
    sheetSnap,
    isPhonePortrait,
    isPhoneLandscape,
    isTablet,
    isFullscreen,
    visibleMapPadding,
    handleFitBounds,
    isCompleted,
    isPlaying,
    prefersReducedMotion,
  ]);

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
    goodsDelivery: row?.goods_delivery,
    accessToken: process.env.REACT_APP_MAPBOX_ACCESS_TOKEN,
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

  const currentStyleLabel = useMemo(() => {
    if (mapStyle === STREET_STYLE) return "Day";
    if (mapStyle === DUSK_STYLE) return "Dusk";
    if (mapStyle === SATELLITE_STYLE) return "Satellite";
    return "Standard";
  }, [mapStyle]);

  const handleResumeFollow = useCallback(() => {
    setFollowVehicle(true);
    const pt = !isCompleted ? liveSnapshot.latestPoint : activePoint;
    if (pt && mapRef.current) {
      mapRef.current.setPadding(visibleMapPadding);
      mapRef.current.easeTo({
        center: [pt.lng, pt.lat],
        zoom: Math.max(mapRef.current.getZoom(), 13),
        duration: prefersReducedMotion ? 0 : 600,
      });
    }
  }, [
    isCompleted,
    liveSnapshot.latestPoint,
    activePoint,
    prefersReducedMotion,
    visibleMapPadding,
  ]);

  const handleFocusEvent = useCallback(
    (evt) => {
      const map = mapRef.current;
      if (!map || !evt) return;
      setFollowVehicle(false);
      map.setPadding(visibleMapPadding);
      map.flyTo({
        center: [evt.lng, evt.lat],
        zoom: 14.5,
        duration: prefersReducedMotion ? 0 : 650,
      });
    },
    [prefersReducedMotion, visibleMapPadding]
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
          handlePlayToggle();
        }
      }
    },
    [isPhonePortrait, isCompleted, points.length, handlePlayToggle, commitSheetSnap]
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
    if (!progressAndEta) return null;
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
                  {isUsingDemoImei ? " (Demo)" : ""}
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
          if (mapRef.current) mapRef.current.resize();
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
        {/* Map Stage */}
        <div className="gps-map-stage">
          <div
            ref={setMapContainerEl}
            className="gps-map-canvas"
            tabIndex={0}
            role="region"
            aria-label={`Interactive GPS map for vehicle ${vehicleNo || "selected vehicle"}. ${
              isCompleted ? "Press Space to toggle route replay." : ""
            }`}
          />

          {/* Phone Floating Top-Left Chip (GJ18AV7497 · Live/Delivered) & Top-Right 44px Close Button */}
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
                  }}
                >
                  {hudText}
                </Typography>
              </div>
            </div>
          )}

          {/* Zone 2: Control Stack (Below X button on Phone) */}
          <MapControlStack
            currentStyleLabel={currentStyleLabel}
            onCycleStyle={() => {
              setUsingStandardFallback(false);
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
            followVehicle={followVehicle}
            onToggleFollow={() => {
              if (!isCompleted) {
                if (followVehicle) {
                  setFollowVehicle(false);
                } else {
                  handleResumeFollow();
                }
              } else if (activePoint && mapRef.current) {
                mapRef.current.setPadding(visibleMapPadding);
                mapRef.current.easeTo({
                  center: [activePoint.lng, activePoint.lat],
                  zoom: Math.max(mapRef.current.getZoom(), 13),
                  duration: prefersReducedMotion ? 0 : 600,
                });
              }
            }}
            displayCount={displayCount}
            onFitBounds={() => handleFitBounds(650)}
            isMobile={isPhoneAny}
            isPhonePortrait={isPhonePortrait}
            isFullscreen={isFullscreen}
            onToggleFullscreen={() => setIsFullscreen((f) => !f)}
            onZoomIn={() =>
              mapRef.current?.zoomIn({ duration: prefersReducedMotion ? 0 : 250 })
            }
            onZoomOut={() =>
              mapRef.current?.zoomOut({ duration: prefersReducedMotion ? 0 : 250 })
            }
            isHudColliding={isHudColliding}
          />

          {/* Floating Re-center button (hidden in Full sheet snap so top map strip stays uncluttered) */}
          {!isCompleted &&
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

          {usingStandardFallback && (
            <Box
              role="status"
              sx={{
                position: "absolute",
                bottom: isPhonePortrait ? currentSheetVisibleHeight + 12 : mapError ? 58 : 12,
                left: 12,
                zIndex: 16,
                bgcolor: "rgba(15, 23, 42, 0.92)",
                color: "#f8fafc",
                px: 1.5,
                py: 0.6,
                borderRadius: 2,
                fontSize: "0.75rem",
                fontWeight: 600,
                boxShadow: "0 4px 12px rgba(0,0,0,0.16)",
              }}
            >
              Using standard map
            </Box>
          )}

          {mapError && (
            <Box
              role="alert"
              sx={{
                position: "absolute",
                bottom: isPhonePortrait ? currentSheetVisibleHeight + 12 : 12,
                left: 12,
                zIndex: 16,
                maxWidth: 320,
                bgcolor: "rgba(254, 242, 242, 0.96)",
                border: "1px solid #fecaca",
                color: "#7f1d1d",
                px: 1.5,
                py: 0.8,
                borderRadius: 2,
                fontSize: "0.75rem",
                fontWeight: 600,
                boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
              }}
            >
              Mapbox notice: {mapError}
            </Box>
          )}

          {/* Loading Shimmer Overlay (under X button) */}
          {(loading || (!mapReady && !errorMsg && !gpsNotLinked)) && (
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
          {!loading && (gpsNotLinked || errorMsg || displayCount === 0) && (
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
                    color: errorMsg ? "#dc2626" : "#b45309",
                    mb: 1,
                  }}
                />
                <Typography variant="subtitle1" fontWeight={700} color="#0f172a">
                  {gpsNotLinked
                    ? GPS_STRINGS.states.gpsNotLinkedTitle
                    : errorMsg
                      ? GPS_STRINGS.states.errorTitle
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
                      : GPS_STRINGS.states.noDataBody(
                          vehicleNo,
                          formatShortDateTimeIST(tripWindow.start),
                          isCompleted ? `${formatShortDateTimeIST(tripWindow.end)} IST` : "now"
                        )}
                </Typography>
                <Box display="flex" alignItems="center" justifyContent="center" gap={1} flexWrap="wrap">
                  {!gpsNotLinked && (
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
                      variant={gpsNotLinked ? "contained" : "outlined"}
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
                onPlayToggle={handlePlayToggle}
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
                        onPlayToggle={handlePlayToggle}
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
                    {isUsingDemoImei && (
                      <div className="gps-demo-banner" role="alert">
                        {GPS_STRINGS.states.demoBanner}
                      </div>
                    )}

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
                        onPlayToggle={handlePlayToggle}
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
                {isUsingDemoImei && (
                  <div className="gps-demo-banner" role="alert">
                    {GPS_STRINGS.states.demoBanner}
                  </div>
                )}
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
                    onPlayToggle={handlePlayToggle}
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
                {isUsingDemoImei && (
                  <div className="gps-demo-banner" role="alert">
                    {GPS_STRINGS.states.demoBanner}
                  </div>
                )}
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
                    onPlayToggle={handlePlayToggle}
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
