// Original top-down container truck vector asset & state palettes for GPS tracking.
// Points North (0 deg) by default; designed on a 32x76 grid (truck body ~21x58 => ~1:2.6 aspect)
// with a ~1.5px white outer halo + thin dark outline so it reads crisply on Day, Dusk & Satellite.

export const TRUCK_STATE_PALETTES = {
  moving: {
    cabFill: "#10b981",
    cabShade: "#059669",
    boxFill: "#10b981",
    boxRoof: "#34d399",
    boxRib: "#047857",
    glowRgba: "rgba(16, 185, 129, 0.36)",
    pulseRgba: "rgba(16, 185, 129, 0.35)",
  },
  stopped: {
    cabFill: "#f59e0b",
    cabShade: "#d97706",
    boxFill: "#f59e0b",
    boxRoof: "#fbbf24",
    boxRib: "#b45309",
    glowRgba: "rgba(245, 158, 11, 0.34)",
    pulseRgba: "rgba(245, 158, 11, 0.30)",
  },
  no_signal: {
    cabFill: "#64748b",
    cabShade: "#475569",
    boxFill: "#64748b",
    boxRoof: "#94a3b8",
    boxRib: "#334155",
    glowRgba: "transparent",
    pulseRgba: "transparent",
  },
  delivered: {
    cabFill: "#10b981",
    cabShade: "#059669",
    boxFill: "#10b981",
    boxRoof: "#34d399",
    boxRib: "#047857",
    glowRgba: "transparent",
    pulseRgba: "transparent",
  },
};

export const TRUCK_STATES = Object.freeze({
  MOVING: "moving",
  STOPPED: "stopped",
  NO_SIGNAL: "no_signal",
  DELIVERED: "delivered",
});

/**
 * Resolve inline CSS custom properties so visual state swaps require zero DOM rebuilds.
 */
export const getTruckCssVars = (state = TRUCK_STATES.MOVING) => {
  const p = TRUCK_STATE_PALETTES[state] || TRUCK_STATE_PALETTES.moving;
  return {
    "--truck-cab-fill": p.cabFill,
    "--truck-cab-shade": p.cabShade,
    "--truck-box-fill": p.boxFill,
    "--truck-box-roof": p.boxRoof,
    "--truck-box-rib": p.boxRib,
    "--truck-glow-color": p.glowRgba,
    "--truck-pulse-color": p.pulseRgba,
  };
};

/**
 * Original top-down container truck SVG pointing UP (0° North).
 * Vector geometry renders sharply on 1x/2x/3x mobile displays.
 */
export const TRUCK_TOP_DOWN_SVG = `
<svg class="truck-svg" viewBox="0 0 32 76" width="100%" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <!-- White outer stroke (~1.5px visual halo) for crisp separation on Satellite / Dusk / Day -->
  <g stroke="#ffffff" stroke-width="4.2" stroke-linejoin="round" stroke-linecap="round">
    <!-- Left & right side mirrors -->
    <rect x="4.2" y="13.8" width="2.4" height="3.6" rx="0.9" fill="#ffffff" />
    <rect x="25.4" y="13.8" width="2.4" height="3.6" rx="0.9" fill="#ffffff" />
    <!-- Cab body -->
    <path d="M7 13.4C7 10.6 9.3 8.8 12.2 8.8H19.8C22.7 8.8 25 10.6 25 13.4V21.8C25 23.0 24.1 23.8 22.9 23.8H9.1C7.9 23.8 7 23.0 7 21.8V13.4Z" fill="#ffffff" />
    <!-- Fifth-wheel hitch neck -->
    <rect x="12.6" y="23.4" width="6.8" height="3.4" rx="1" fill="#ffffff" />
    <!-- Container box (approx 1:2.6 combined width:length silhouette) -->
    <rect x="5.5" y="26.6" width="21" height="40.8" rx="2.3" fill="#ffffff" />
  </g>

  <!-- Chassis hitch neck between cab and container -->
  <rect x="12.6" y="23.2" width="6.8" height="3.8" rx="0.8" fill="#1e293b" stroke="#0f172a" stroke-width="0.9" />

  <!-- Side mirrors -->
  <rect x="4.2" y="13.8" width="2.4" height="3.6" rx="0.9" fill="#1e293b" stroke="#0f172a" stroke-width="0.8" />
  <rect x="25.4" y="13.8" width="2.4" height="3.6" rx="0.9" fill="#1e293b" stroke="#0f172a" stroke-width="0.8" />

  <!-- Tractor Cab -->
  <path d="M7 13.4C7 10.6 9.3 8.8 12.2 8.8H19.8C22.7 8.8 25 10.6 25 13.4V21.8C25 23.0 24.1 23.8 22.9 23.8H9.1C7.9 23.8 7 23.0 7 21.8V13.4Z"
        fill="var(--truck-cab-fill, #10b981)"
        stroke="#0f172a"
        stroke-width="1.15"
        stroke-linejoin="round" />

  <!-- Cab roof visor / hood panel shading -->
  <path d="M8.6 18.0H23.4V21.4C23.4 22.1 22.9 22.6 22.1 22.6H9.9C9.1 22.6 8.6 22.1 8.6 21.4V18.0Z"
        fill="var(--truck-cab-shade, #059669)"
        opacity="0.7" />

  <!-- Panoramic cab windscreen -->
  <path d="M8.7 15.1C8.7 12.5 10.9 11.3 16 11.3C21.1 11.3 23.3 12.5 23.3 15.1L22.0 17.4C19.3 16.7 12.7 16.7 10.0 17.4L8.7 15.1Z"
        fill="#0f172a"
        stroke="#020617"
        stroke-width="0.6"
        stroke-linejoin="round" />
  <!-- Subtle glass glare -->
  <path d="M10.5 13.3C12.2 12.4 14.4 12.1 17.4 12.3"
        stroke="rgba(226, 232, 240, 0.55)"
        stroke-width="0.9"
        stroke-linecap="round" />

  <!-- Front headlight lenses -->
  <rect x="8.2" y="9.1" width="2.7" height="1.2" rx="0.6" fill="#fef3c7" opacity="0.95" />
  <rect x="21.1" y="9.1" width="2.7" height="1.2" rx="0.6" fill="#fef3c7" opacity="0.95" />

  <!-- Container Box -->
  <rect x="5.5" y="26.6" width="21" height="40.8" rx="2.3"
        fill="var(--truck-box-fill, #10b981)"
        stroke="#0f172a"
        stroke-width="1.15" />

  <!-- Subtle raised roof highlight inset -->
  <rect x="7.4" y="28.3" width="17.2" height="36.2" rx="1.2"
        fill="var(--truck-box-roof, #34d399)"
        opacity="0.28" />

  <!-- Corrugated container cross-ribs -->
  <g stroke="var(--truck-box-rib, #047857)" stroke-width="0.95" opacity="0.65" stroke-linecap="round">
    <line x1="7.4" y1="32.4" x2="24.6" y2="32.4" />
    <line x1="7.4" y1="37.8" x2="24.6" y2="37.8" />
    <line x1="7.4" y1="43.2" x2="24.6" y2="43.2" />
    <line x1="7.4" y1="48.6" x2="24.6" y2="48.6" />
    <line x1="7.4" y1="54.0" x2="24.6" y2="54.0" />
    <line x1="7.4" y1="59.4" x2="24.6" y2="59.4" />
  </g>

  <!-- Container side rails & rear door latch line -->
  <line x1="7.6" y1="28.2" x2="7.6" y2="64.8" stroke="#0f172a" stroke-width="0.55" opacity="0.32" />
  <line x1="24.4" y1="28.2" x2="24.4" y2="64.8" stroke="#0f172a" stroke-width="0.55" opacity="0.32" />
  <line x1="6.4" y1="64.6" x2="25.6" y2="64.6" stroke="#0f172a" stroke-width="0.9" opacity="0.55" />
  <line x1="16" y1="64.6" x2="16" y2="67.2" stroke="#0f172a" stroke-width="0.9" opacity="0.65" />
</svg>
`;

export const TRUCK_SYMBOL_IMAGE_IDS = {
  moving: "gps-truck-sym-moving",
  stopped: "gps-truck-sym-stopped",
  no_signal: "gps-truck-sym-no_signal",
  delivered: "gps-truck-sym-delivered",
};

/**
 * Resolve CSS variables in TRUCK_TOP_DOWN_SVG to concrete hex colors for Canvas/Mapbox Image decoding.
 */
export const buildResolvedTruckSvg = (state = TRUCK_STATES.MOVING, pxW = 66, pxH = 156) => {
  const p = TRUCK_STATE_PALETTES[state] || TRUCK_STATE_PALETTES.moving;
  return TRUCK_TOP_DOWN_SVG.replace('width="100%" height="100%"', `width="${pxW}" height="${pxH}"`)
    .replaceAll("var(--truck-cab-fill, #10b981)", p.cabFill)
    .replaceAll("var(--truck-cab-shade, #059669)", p.cabShade)
    .replaceAll("var(--truck-box-fill, #10b981)", p.boxFill)
    .replaceAll("var(--truck-box-roof, #34d399)", p.boxRoof)
    .replaceAll("var(--truck-box-rib, #047857)", p.boxRib);
};

/**
 * Register crisp 3x-DPR top-down truck images per state for same-frame GL symbol rendering.
 */
export const registerTruckSymbolImages = (map) => {
  if (!map || typeof Image === "undefined" || typeof document === "undefined") return;
  const pxRatio = 3;
  const w = 22 * pxRatio; // 66px
  const h = 52 * pxRatio; // 156px

  Object.entries(TRUCK_SYMBOL_IMAGE_IDS).forEach(([state, imgId]) => {
    if (map.hasImage(imgId)) return;
    const svg = buildResolvedTruckSvg(state, w, h);
    const img = new Image(w, h);
    img.onload = () => {
      try {
        if (!map || map._removed || map.hasImage(imgId)) return;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, w, h);
        map.addImage(imgId, ctx.getImageData(0, 0, w, h), { pixelRatio: pxRatio });
      } catch {
        // Ignore if style changed mid-decode
      }
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
};
