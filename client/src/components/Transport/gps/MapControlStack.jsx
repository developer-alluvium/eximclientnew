import React from "react";
import { Tooltip } from "@mui/material";
import {
  MyLocation as FollowIcon,
  FilterCenterFocus as FitRouteIcon,
  Layers as LayersIcon,
  Fullscreen as FullscreenIcon,
  FullscreenExit as FullscreenExitIcon,
  Add as ZoomInIcon,
  Remove as ZoomOutIcon,
} from "@mui/icons-material";

/**
 * Grouped vertical map control stack.
 * - Phone (<=600px): Layers, Fit route, and Follow (Live mode only); hides Zoom & Fullscreen.
 * - Tablet/Desktop: adds Fullscreen + Zoom In/Out with distinct Fit Route vs Fullscreen icons.
 */
export default function MapControlStack({
  currentStyleLabel,
  onCycleStyle,
  isCompleted,
  isPlaying = false,
  followVehicle,
  onToggleFollow,
  displayCount,
  onFitBounds,
  isMobile,
  isPhonePortrait = false,
  isFullscreen,
  onToggleFullscreen,
  onZoomIn,
  onZoomOut,
  isHudColliding = false,
}) {
  const canFollow = !isCompleted || isPlaying;
  const locateLabel = canFollow
    ? followVehicle
      ? "Following Vehicle (Click to unlock)"
      : "Re-center & Follow Vehicle"
    : "Center on Vehicle";

  const showFollowOnPhone = !isPhonePortrait || canFollow;

  return (
    <div
      className={`gps-map-control-stack ${
        isPhonePortrait ? "is-phone-stack" : isHudColliding ? "is-below-hud" : ""
      }`}
      role="toolbar"
      aria-label="Map controls"
    >
      <Tooltip title={`Map Style: ${currentStyleLabel} (Click to switch)`} placement="left">
        <button
          type="button"
          className="gps-ctrl-btn"
          aria-label={`Switch map style, current is ${currentStyleLabel}`}
          onClick={onCycleStyle}
        >
          <LayersIcon fontSize="small" />
        </button>
      </Tooltip>

      <div className="gps-ctrl-divider" />

      <Tooltip title="Fit Full Route" placement="left">
        <button
          type="button"
          className="gps-ctrl-btn"
          aria-label="Fit full route on map"
          disabled={displayCount === 0}
          onClick={onFitBounds}
        >
          <FitRouteIcon fontSize="small" />
        </button>
      </Tooltip>

      {showFollowOnPhone && (
        <>
          <div className="gps-ctrl-divider" />
          <Tooltip title={locateLabel} placement="left">
            <button
              type="button"
              className={`gps-ctrl-btn ${canFollow && followVehicle ? "is-active" : ""}`}
              aria-label={locateLabel}
              aria-pressed={canFollow ? followVehicle : undefined}
              disabled={displayCount === 0}
              onClick={onToggleFollow}
            >
              <FollowIcon fontSize="small" />
            </button>
          </Tooltip>
        </>
      )}

      {!isPhonePortrait && (
        <>
          <div className="gps-ctrl-divider" />
          <Tooltip
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen Map"}
            placement="left"
          >
            <button
              type="button"
              className={`gps-ctrl-btn ${isFullscreen ? "is-active-blue" : ""}`}
              aria-label={isFullscreen ? "Exit fullscreen map" : "Enter fullscreen map"}
              aria-pressed={isFullscreen}
              onClick={onToggleFullscreen}
            >
              {isFullscreen ? (
                <FullscreenExitIcon fontSize="small" />
              ) : (
                <FullscreenIcon fontSize="small" />
              )}
            </button>
          </Tooltip>

          <div className="gps-ctrl-divider" />

          <Tooltip title="Zoom In" placement="left">
            <button
              type="button"
              className="gps-ctrl-btn"
              aria-label="Zoom in map"
              onClick={onZoomIn}
            >
              <ZoomInIcon fontSize="small" />
            </button>
          </Tooltip>

          <div className="gps-ctrl-divider" />

          <Tooltip title="Zoom Out" placement="left">
            <button
              type="button"
              className="gps-ctrl-btn"
              aria-label="Zoom out map"
              onClick={onZoomOut}
            >
              <ZoomOutIcon fontSize="small" />
            </button>
          </Tooltip>
        </>
      )}
    </div>
  );
}
