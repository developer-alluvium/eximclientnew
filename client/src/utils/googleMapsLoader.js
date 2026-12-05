// Shared singleton loader, style themes, padded projection helper, and DOM OverlayView factory for Google Maps JS API

const GOOGLE_MAPS_SCRIPT_ID = "exim-google-maps-sdk";

export const GOOGLE_DUSK_STYLES = [
  { elementType: "geometry", stylers: [{ color: "#1d2c4d" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#8ec3b9" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#1a3646" }] },
  { featureType: "administrative.country", elementType: "geometry.stroke", stylers: [{ color: "#4b6878" }] },
  { featureType: "landscape.man_made", elementType: "geometry.stroke", stylers: [{ color: "#334e87" }] },
  { featureType: "landscape.natural", elementType: "geometry", stylers: [{ color: "#023e58" }] },
  { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#304a7d" }] },
  { featureType: "road", elementType: "labels.text.fill", stylers: [{ color: "#98a5be" }] },
  { featureType: "road", elementType: "labels.text.stroke", stylers: [{ color: "#1d2c4d" }] },
  { featureType: "road.highway", elementType: "geometry", stylers: [{ color: "#2c6675" }] },
  { featureType: "road.highway", elementType: "geometry.stroke", stylers: [{ color: "#255763" }] },
  { featureType: "road.highway", elementType: "labels.text.fill", stylers: [{ color: "#b0d5ce" }] },
  { featureType: "road.highway", elementType: "labels.text.stroke", stylers: [{ color: "#023e58" }] },
  { featureType: "transit", elementType: "labels", stylers: [{ visibility: "off" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#0e1626" }] },
  { featureType: "water", elementType: "labels.text.fill", stylers: [{ color: "#4e6d70" }] },
];

export const GOOGLE_DAY_STYLES = [
  { featureType: "poi.business", stylers: [{ visibility: "off" }] },
  { featureType: "transit", elementType: "labels.icon", stylers: [{ visibility: "off" }] },
];

let loadPromise = null;
let lastAuthError = "";
const authErrorSubscribers = new Set();

if (typeof window !== "undefined") {
  const prevAuthFailure = window.gm_authFailure;
  window.gm_authFailure = (...args) => {
    lastAuthError = `Google Maps API key/referrer error on ${window.location.origin}. Check HTTP referrer restrictions and ensure Maps JavaScript API is enabled.`;
    authErrorSubscribers.forEach((cb) => {
      try {
        cb(lastAuthError);
      } catch {
        // ignore subscriber errors
      }
    });
    if (typeof prevAuthFailure === "function") {
      try {
        prevAuthFailure(...args);
      } catch {
        // ignore previous handler error
      }
    }
  };
}

export function subscribeGoogleMapsAuthError(cb) {
  if (typeof cb !== "function") return () => {};
  authErrorSubscribers.add(cb);
  if (lastAuthError) cb(lastAuthError);
  return () => {
    authErrorSubscribers.delete(cb);
  };
}

/**
 * Load Google Maps JavaScript API (`maps.googleapis.com/maps/api/js`) once cleanly.
 * Shares a single global promise across Transport GPS Modal & Elock maps, resilient to CRA HMR.
 */
export function loadGoogleMapsApi(apiKey = process.env.REACT_APP_GOOGLE_MAPS_API_KEY) {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Google Maps requires a browser environment."));
  }
  if (lastAuthError) {
    return Promise.reject(new Error(lastAuthError));
  }
  if (window.google?.maps?.Map) {
    return Promise.resolve(window.google.maps);
  }
  if (loadPromise) {
    return loadPromise;
  }

  const trimmedKey = String(apiKey || "").trim();
  if (!trimmedKey) {
    return Promise.reject(
      new Error(
        "Missing REACT_APP_GOOGLE_MAPS_API_KEY in client/.env (if you just added it, restart npm start)."
      )
    );
  }

  loadPromise = new Promise((resolve, reject) => {
    const callbackName = "__eximGoogleMapsReady";
    let settled = false;
    let timeoutId = null;
    let pollId = null;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (pollId) clearInterval(pollId);
      try {
        delete window[callbackName];
      } catch {
        window[callbackName] = undefined;
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      loadPromise = null;
      cleanup();
      reject(err);
    };

    const succeed = () => {
      if (settled) return;
      if (!window.google?.maps?.Map) return;
      settled = true;
      cleanup();
      resolve(window.google.maps);
    };

    const unsubAuth = subscribeGoogleMapsAuthError((msg) => {
      unsubAuth();
      fail(new Error(msg));
    });

    window[callbackName] = () => {
      if (window.google?.maps?.Map) {
        unsubAuth();
        succeed();
      }
    };

    // Fallback poll in case script.onload / HMR already executed Google Maps without firing callback
    pollId = setInterval(() => {
      if (window.google?.maps?.Map) {
        unsubAuth();
        succeed();
      }
    }, 150);

    timeoutId = setTimeout(() => {
      unsubAuth();
      const stalled = document.getElementById(GOOGLE_MAPS_SCRIPT_ID);
      if (stalled && !window.google?.maps?.Map) stalled.remove();
      fail(
        new Error(
          `Timed out loading Google Maps from maps.googleapis.com for ${window.location.origin}. Check internet access, ad-blocker, or API key setup.`
        )
      );
    }, 10000);

    // Clear stale/HMR script tags that never initialized window.google.maps.Map
    const existing = document.getElementById(GOOGLE_MAPS_SCRIPT_ID);
    if (existing) {
      if (window.google?.maps?.Map) {
        unsubAuth();
        succeed();
        return;
      }
      if (existing.getAttribute("data-key") === trimmedKey && !existing.getAttribute("data-failed")) {
        existing.addEventListener("load", () => setTimeout(succeed, 50));
        existing.addEventListener("error", () => {
          existing.setAttribute("data-failed", "1");
          existing.remove();
          unsubAuth();
          fail(new Error("Failed to load Google Maps JS SDK."));
        });
        return;
      }
      existing.remove();
    }

    const script = document.createElement("script");
    script.id = GOOGLE_MAPS_SCRIPT_ID;
    script.setAttribute("data-key", trimmedKey);
    script.async = true;
    script.defer = true;
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
      trimmedKey
    )}&v=weekly&libraries=geometry&callback=${callbackName}`;
    script.onload = () => {
      setTimeout(() => {
        if (window.google?.maps?.Map) {
          unsubAuth();
          succeed();
        }
      }, 50);
    };
    script.onerror = () => {
      script.setAttribute("data-failed", "1");
      script.remove();
      unsubAuth();
      fail(new Error("Failed to load Google Maps JS SDK (network or content blocker error)."));
    };

    document.head.appendChild(script);
  });

  return loadPromise;
}

/**
 * Convert {top, right, bottom, left} viewport padding into an offset Google Maps camera center
 * so focused pins/trucks sit centered in the visible map strip above any bottom sheet.
 */
export function offsetCenterForPadding(lat, lng, zoom, padding = null) {
  if (!padding || !Number.isFinite(zoom)) return { lat, lng };
  const offsetPxX = ((padding.left || 0) - (padding.right || 0)) / 2;
  const offsetPxY = ((padding.bottom || 0) - (padding.top || 0)) / 2;
  if (Math.abs(offsetPxX) < 1 && Math.abs(offsetPxY) < 1) {
    return { lat, lng };
  }

  const worldScale = 256 * Math.pow(2, zoom);
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const clampedSin = Math.max(-0.9999, Math.min(0.9999, sinLat));
  const worldX = ((lng + 180) / 360) * worldScale;
  const worldY =
    (0.5 - Math.log((1 + clampedSin) / (1 - clampedSin)) / (4 * Math.PI)) * worldScale;

  // Shifting camera center toward padded region keeps target inside visible viewport
  const nextX = worldX - offsetPxX;
  const nextY = worldY + offsetPxY;

  const nextLng = (nextX / worldScale) * 360 - 180;
  const latRadians = Math.PI * (1 - (2 * nextY) / worldScale);
  const nextLat = (Math.atan(Math.sinh(latRadians)) * 180) / Math.PI;
  if (!Number.isFinite(nextLat) || !Number.isFinite(nextLng)) {
    return { lat, lng };
  }
  return { lat: nextLat, lng: nextLng };
}

/**
 * Project [lng, lat] to local pixel coordinates using standard Web Mercator formula
 * matching Google Maps zoom level (`scale = 256 * 2^zoom`) for O(1) sub-pixel checks.
 */
export function projectLngLatMercator(lng, lat, zoom = 12) {
  const worldScale = 256 * Math.pow(2, Number(zoom) || 12);
  const sinLat = Math.max(-0.9999, Math.min(0.9999, Math.sin((lat * Math.PI) / 180)));
  return {
    x: ((lng + 180) / 360) * worldScale,
    y: (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * worldScale,
  };
}

export function unprojectMercatorPx(x, y, zoom = 12) {
  const worldScale = 256 * Math.pow(2, Number(zoom) || 12);
  const lng = (x / worldScale) * 360 - 180;
  const latRadians = Math.PI * (1 - (2 * y) / worldScale);
  const lat = (Math.atan(Math.sinh(latRadians)) * 180) / Math.PI;
  return { lng, lat };
}

/**
 * Lightweight Google Maps OverlayView hosting an arbitrary clickable HTML element (`A`, `B`, or Top-Down Truck).
 * Positions inside `overlayMouseTarget` using GPU `translate3d` synchronized in Google's `draw()` cycle.
 */
export function createGoogleHtmlMarker(
  mapsApi,
  map,
  { element, lat, lng, anchor = "center", zIndex = 10 }
) {
  class HtmlMarkerOverlay extends mapsApi.OverlayView {
    constructor() {
      super();
      this._el = element;
      this._pos = new mapsApi.LatLng(lat, lng);
      this._anchor = anchor;
      this._zIndex = zIndex;
      this._mounted = false;
      this.setMap(map);
    }

    onAdd() {
      const panes = this.getPanes();
      const targetPane = panes?.overlayMouseTarget || panes?.floatPane;
      if (targetPane && this._el && !this._el.parentElement) {
        this._el.style.position = "absolute";
        this._el.style.top = "0px";
        this._el.style.left = "0px";
        this._el.style.zIndex = String(this._zIndex);
        targetPane.appendChild(this._el);
        this._mounted = true;
      }
    }

    draw() {
      const proj = this.getProjection();
      if (!proj || !this._el || !this._pos) return;
      const px = proj.fromLatLngToDivPixel(this._pos);
      if (!px) return;
      const offsetTransform =
        this._anchor === "bottom"
          ? "translate(-50%, -100%)"
          : "translate(-50%, -50%)";
      this._el.style.transform = `translate3d(${px.x.toFixed(1)}px, ${px.y.toFixed(
        1
      )}px, 0) ${offsetTransform}`;
    }

    onRemove() {
      if (this._el?.parentElement) {
        this._el.parentElement.removeChild(this._el);
      }
      this._mounted = false;
    }

    getElement() {
      return this._el;
    }

    setLngLat([nextLng, nextLat]) {
      this._pos = new mapsApi.LatLng(nextLat, nextLng);
      if (this._mounted) {
        this.draw();
      }
    }

    getPosition() {
      return this._pos;
    }

    remove() {
      this.setMap(null);
    }
  }

  return new HtmlMarkerOverlay();
}

export function getGoogleMapOptionsForStyle(styleKey) {
  if (styleKey === "satellite") {
    return { mapTypeId: "hybrid", styles: [] };
  }
  if (styleKey === "dusk") {
    return { mapTypeId: "roadmap", styles: GOOGLE_DUSK_STYLES };
  }
  return { mapTypeId: "roadmap", styles: GOOGLE_DAY_STYLES };
}
