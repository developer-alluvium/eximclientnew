import React from "react";

export const isGpsDebugEnabled = () => {
  if (process.env.NODE_ENV !== "development" || typeof window === "undefined") {
    return false;
  }
  try {
    return new URLSearchParams(window.location.search).get("gpsDebug") === "1";
  } catch {
    return false;
  }
};

export const createDebugCounters = () => ({
  setCenter: 0,
  jumpTo: 0,
  easeTo: 0,
  flyTo: 0,
  fitBounds: 0,
  setPadding: 0,
  resize: 0,
  setZoom: 0,
  setData: 0,
  setPaintProperty: 0,
  setLayoutProperty: 0,
  markerSetLngLat: 0,
  resizeObserverCallbacks: 0,
  modalReRenders: 0,
  movestartUser: 0,
  movestartProg: 0,
  moveendUser: 0,
  moveendProg: 0,
  zoomstartUser: 0,
  zoomstartProg: 0,
  zoomendUser: 0,
  zoomendProg: 0,
  skippedSubPixelMoves: 0,
});

export const DEFAULT_DEBUG_TOGGLES = {
  cameraFollow: true,
  lodSwitching: true,
  allowSetPadding: true,
  resizeObserverResize: true,
  useSymbolTruck: false,
  initialPlayZoom: true,
};

/**
 * Wrap Google Maps (or Mapbox) instance methods & events once (dev-only ?gpsDebug=1)
 * so per-second playback counters capture every real call accurately.
 */
export const attachMapDebugInstrument = (map, countersRef) => {
  if (!map || map.__gpsInstrumented) return () => {};
  map.__gpsInstrumented = true;

  const methods = [
    "setCenter",
    "moveCamera",
    "panTo",
    "jumpTo",
    "easeTo",
    "flyTo",
    "fitBounds",
    "setPadding",
    "resize",
    "setZoom",
    "setPaintProperty",
    "setLayoutProperty",
  ];
  const originals = {};

  methods.forEach((name) => {
    if (typeof map[name] === "function") {
      originals[name] = map[name].bind(map);
      map[name] = (...args) => {
        if (countersRef.current) {
          const metricKey =
            name === "moveCamera" || name === "panTo" ? "setCenter" : name;
          countersRef.current[metricKey] = (countersRef.current[metricKey] || 0) + 1;
        }
        return originals[name](...args);
      };
    }
  });

  if (typeof window !== "undefined" && window.google?.maps?.event && typeof map.addListener === "function") {
    const l1 = map.addListener("dragstart", () => {
      if (countersRef.current) countersRef.current.movestartUser += 1;
    });
    const l2 = map.addListener("idle", () => {
      if (countersRef.current) countersRef.current.moveendProg += 1;
    });
    const l3 = map.addListener("zoom_changed", () => {
      if (countersRef.current) countersRef.current.zoomendProg += 1;
    });
    return () => {
      l1?.remove?.();
      l2?.remove?.();
      l3?.remove?.();
    };
  }

  return () => {};
};

/**
 * Dev-only floating diagnostics & feature-isolation toggle overlay (?gpsDebug=1).
 */
export default function GpsDebugOverlay({
  snapshot,
  toggles,
  onToggle,
}) {
  return (
    <div
      style={{
        position: "absolute",
        top: 56,
        left: 10,
        zIndex: 40,
        background: "rgba(15, 23, 42, 0.94)",
        color: "#e2e8f0",
        border: "1px solid rgba(148, 163, 184, 0.45)",
        borderRadius: 10,
        padding: "8px 10px",
        fontSize: "11px",
        lineHeight: 1.35,
        maxWidth: 270,
        fontFamily: "monospace",
        boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
      }}
    >
      <div style={{ fontWeight: 800, color: "#38bdf8", marginBottom: 4 }}>
        GPS DEBUG (/s) · {snapshot.rectStr}
        {snapshot.sizeDeltaPx > 1 && (
          <span style={{ color: "#f87171" }}> (Δ{snapshot.sizeDeltaPx}px!)</span>
        )}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "2px 8px", marginBottom: 6 }}>
        <span>setCenter: {snapshot.setCenter}</span>
        <span>jumpTo: {snapshot.jumpTo}</span>
        <span>ease/fly: {snapshot.easeTo}/{snapshot.flyTo}</span>
        <span>fit/zoom: {snapshot.fitBounds}/{snapshot.setZoom}</span>
        <span>setPadding: {snapshot.setPadding}</span>
        <span>resize/RO: {snapshot.resize}/{snapshot.resizeObserverCallbacks}</span>
        <span>setData: {snapshot.setData}</span>
        <span>paint/lay: {snapshot.setPaintProperty}/{snapshot.setLayoutProperty}</span>
        <span>setLngLat: {snapshot.markerSetLngLat}</span>
        <span>renders: {snapshot.modalReRenders}</span>
        <span>ms/me(U/P): {snapshot.movestartUser + snapshot.moveendUser}/{snapshot.movestartProg + snapshot.moveendProg}</span>
        <span>zs/ze(U/P): {snapshot.zoomstartUser + snapshot.zoomendUser}/{snapshot.zoomstartProg + snapshot.zoomendProg}</span>
      </div>
      <div style={{ borderTop: "1px solid rgba(148,163,184,0.3)", paddingTop: 4, display: "flex", flexWrap: "wrap", gap: 4 }}>
        {[
          ["cameraFollow", "Follow"],
          ["lodSwitching", "LOD"],
          ["allowSetPadding", "Padding"],
          ["resizeObserverResize", "RO Resize"],
          ["useSymbolTruck", "GL Truck"],
          ["initialPlayZoom", "InitZoom"],
        ].map(([k, label]) => (
          <label
            key={k}
            style={{ display: "inline-flex", alignItems: "center", gap: 3, cursor: "pointer" }}
          >
            <input
              type="checkbox"
              checked={Boolean(toggles[k])}
              onChange={(e) => onToggle(k, e.target.checked)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
