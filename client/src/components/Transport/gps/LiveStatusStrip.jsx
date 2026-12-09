import React from "react";
import {
  Box,
  Typography,
  Chip,
  Switch,
  IconButton,
  Slider,
  Select,
  MenuItem,
} from "@mui/material";
import {
  PlayArrow as PlayIcon,
  Pause as PauseIcon,
  Replay as ReplayIcon,
  WifiOff as OfflineIcon,
} from "@mui/icons-material";
import {
  REPLAY_SPEEDS,
  STOP_SPEED_THRESHOLD_KMH,
  formatCompactTime,
  formatDurationMinutes,
  formatRelativePing,
  formatShortDateTimeIST,
} from "./gpsMath";
import { GPS_STRINGS } from "./gpsStrings";

/**
 * Completed Mode Replay Scrubber Dock (▶ Play/Pause, Scrubber, 1x..10x Speed dropdown, Reset).
 */
export function ReplayControlsDock({
  isMobile,
  compactPeek = false,
  points = [],
  playbackIdx,
  isPlaying,
  playbackSpeed,
  activePoint,
  onPlayToggle,
  onSeek,
  onSpeedChange,
  onReset,
}) {
  if (!points || points.length <= 1) return null;

  const progressPct = Math.round(
    (Math.min(playbackIdx, points.length - 1) / Math.max(1, points.length - 1)) * 100
  );

  return (
    <div className={`gps-playback-dock ${compactPeek ? "is-compact-peek" : ""}`}>
      <div className="playback-controls-row">
        <IconButton
          size="small"
          onClick={onPlayToggle}
          aria-label={isPlaying ? GPS_STRINGS.controls.pauseReplay : GPS_STRINGS.controls.playReplay}
          sx={{
            bgcolor: "#2563eb",
            color: "#ffffff",
            width: isMobile ? 44 : 34,
            height: isMobile ? 44 : 34,
            "&:hover": { bgcolor: "#1d4ed8" },
            "&:focus-visible": { outline: "2px solid #93c5fd", outlineOffset: 2 },
          }}
        >
          {isPlaying ? <PauseIcon fontSize="small" /> : <PlayIcon fontSize="small" />}
        </IconButton>

        <Slider
          size="small"
          min={0}
          max={points.length - 1}
          value={Math.min(playbackIdx, points.length - 1)}
          onChange={(_, val) => onSeek(Number(val))}
          aria-label={GPS_STRINGS.controls.replayTimeline}
          sx={{
            color: "#60a5fa",
            mx: 0.5,
            "& .MuiSlider-thumb": { width: isMobile ? 18 : 14, height: isMobile ? 18 : 14 },
          }}
        />

        <Select
          size="small"
          value={playbackSpeed}
          onChange={(e) => onSpeedChange(Number(e.target.value))}
          inputProps={{ "aria-label": GPS_STRINGS.controls.replaySpeed }}
          renderValue={(val) => `${val}x`}
          MenuProps={{
            anchorOrigin: { vertical: "top", horizontal: "right" },
            transformOrigin: { vertical: "bottom", horizontal: "right" },
            PaperProps: {
              sx: {
                maxHeight: 260,
                bgcolor: "#0f172a",
                color: "#f8fafc",
                border: "1px solid rgba(148, 163, 184, 0.35)",
                borderRadius: 2,
                "& .MuiMenuItem-root": {
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  minHeight: isMobile ? 44 : 32,
                  "&.Mui-selected": {
                    bgcolor: "rgba(59, 130, 246, 0.32)",
                    color: "#bfdbfe",
                  },
                  "&:hover": {
                    bgcolor: "rgba(255, 255, 255, 0.1)",
                  },
                },
              },
            },
          }}
          sx={{
            width: { xs: 72, sm: 68 },
            minWidth: { xs: 72, sm: 68 },
            minHeight: { xs: 44, sm: 32 },
            height: { xs: 44, sm: 32 },
            color: "#f1f5f9",
            bgcolor: "rgba(255,255,255,0.12)",
            fontSize: "0.75rem",
            fontWeight: 700,
            fontVariantNumeric: "tabular-nums",
            borderRadius: 1.5,
            "& .MuiSelect-select": {
              py: 0,
              pl: 1,
              pr: "24px !important",
              display: "flex",
              alignItems: "center",
            },
            "& .MuiOutlinedInput-notchedOutline": {
              borderColor: "rgba(148, 163, 184, 0.35)",
            },
            "&:hover .MuiOutlinedInput-notchedOutline": {
              borderColor: "rgba(148, 163, 184, 0.65)",
            },
            "& .MuiSelect-icon": {
              color: "#e2e8f0",
              right: 4,
            },
          }}
        >
          {REPLAY_SPEEDS.map((spd) => (
            <MenuItem key={spd} value={spd}>
              {spd}x
            </MenuItem>
          ))}
        </Select>

        {!compactPeek && (
          <IconButton
            size="small"
            onClick={onReset}
            aria-label={GPS_STRINGS.controls.resetReplay}
            title="Reset replay"
            sx={{
              color: "#cbd5e1",
              minWidth: isMobile ? 44 : 34,
              minHeight: isMobile ? 44 : 34,
              "&:hover": { color: "#ffffff", bgcolor: "rgba(255,255,255,0.1)" },
              "&:focus-visible": { outline: "2px solid #93c5fd", outlineOffset: 2 },
            }}
          >
            <ReplayIcon sx={{ fontSize: 18 }} />
          </IconButton>
        )}
      </div>

      {!compactPeek && (
        <div className="playback-times-row">
          <span className="playback-time-edge">{formatCompactTime(points[0]?.time)} IST</span>
          <span className="playback-time-mid" style={{ color: "#bfdbfe" }}>
            {isPlaying
              ? `Playing · ${formatShortDateTimeIST(activePoint?.time)} (${progressPct}%)`
              : `${progressPct}%`}
          </span>
          <span className="playback-time-edge" style={{ textAlign: "right" }}>
            {formatCompactTime(points[points.length - 1]?.time)} IST
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * Goods-Owner Status Headline Card:
 * - Plain sentence + color-coded chip ("In transit", "Stopped", "No signal", "Delivered")
 * - Always shows "Updated X min ago"
 * - Never mentions ignition, engine, parked (engine off), Drive/Idle/Stop, IMEI, or GPS points
 */
export default function LiveStatusStrip({
  isCompleted,
  streamStatus,
  isNoSignal,
  isTrackerOffline,
  latestPoint,
  stoppedSinceMs,
  pingNowMs,
  followVehicle,
  onFollowSwitchChange,
  tripWindow,
  placeName,
  showFollowSwitch = true,
}) {
  const updatedText = latestPoint?.time
    ? GPS_STRINGS.updatedAgo(formatRelativePing(latestPoint.time, pingNowMs))
    : GPS_STRINGS.updatedJustNow;

  if (!isCompleted) {
    const isMoving = Number(latestPoint?.speed ?? 0) > STOP_SPEED_THRESHOLD_KMH;
    const speedKmh = latestPoint?.speed != null ? Math.round(latestPoint.speed) : 0;
    const pingGapMin =
      latestPoint?.time != null
        ? Math.max(1, Math.round((pingNowMs - new Date(latestPoint.time).getTime()) / 60000))
        : 0;
    const stoppedSinceDur =
      stoppedSinceMs != null
        ? formatDurationMinutes(Math.max(1, (pingNowMs - stoppedSinceMs) / 60000))
        : "0m";

    let chipLabel = GPS_STRINGS.badges.inTransit;
    let chipBg = "#047857";
    let cardVariantClass = "is-live";
    let headline = GPS_STRINGS.headlines.awaitingSignal;
    let showDot = false;

    if (streamStatus === "reconnecting") {
      chipLabel = GPS_STRINGS.badges.reconnecting;
      chipBg = "#0369a1";
      cardVariantClass = "";
      headline = latestPoint
        ? isMoving
          ? GPS_STRINGS.headlines.inTransit(speedKmh)
          : GPS_STRINGS.headlines.stopped(placeName, stoppedSinceDur)
        : GPS_STRINGS.headlines.awaitingSignal;
    } else if (isTrackerOffline) {
      chipLabel = GPS_STRINGS.badges.offline;
      chipBg = "#dc2626";
      cardVariantClass = "is-alert";
      headline = GPS_STRINGS.headlines.noSignal(pingGapMin, placeName);
    } else if (isNoSignal) {
      chipLabel = GPS_STRINGS.badges.noSignal;
      chipBg = "#b45309";
      cardVariantClass = "is-warn";
      headline = GPS_STRINGS.headlines.noSignal(pingGapMin, placeName);
    } else if (latestPoint) {
      if (isMoving) {
        chipLabel = GPS_STRINGS.badges.inTransit;
        chipBg = "#047857";
        headline = GPS_STRINGS.headlines.inTransit(speedKmh);
        showDot = true;
      } else {
        chipLabel = GPS_STRINGS.badges.stopped;
        chipBg = "#b45309";
        cardVariantClass = "is-warn";
        headline = GPS_STRINGS.headlines.stopped(placeName, stoppedSinceDur);
      }
    }

    return (
      <Box display="flex" flexDirection="column" gap={0.8}>
        <div className={`gps-status-card ${cardVariantClass}`} role="status" aria-live="polite">
          <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
            <Box display="flex" alignItems="center" gap={0.8}>
              <Chip
                size="small"
                icon={
                  showDot ? <span className="gps-live-dot" style={{ marginLeft: 6 }} /> : undefined
                }
                label={chipLabel}
                sx={{
                  height: 22,
                  fontSize: "0.75rem",
                  fontWeight: 800,
                  bgcolor: chipBg,
                  color: "#ffffff",
                }}
              />
              <Typography variant="caption" fontWeight={600} color="#334155" fontSize="0.75rem">
                {updatedText}
              </Typography>
            </Box>

            {showFollowSwitch && (
              <Box display="flex" alignItems="center" gap={0.4}>
                <Typography
                  component="label"
                  htmlFor="gps-follow-switch"
                  variant="caption"
                  fontWeight={700}
                  color="#0f172a"
                  fontSize="0.75rem"
                  sx={{ cursor: "pointer" }}
                >
                  {GPS_STRINGS.sheet.followSwitch}
                </Typography>
                <Switch
                  id="gps-follow-switch"
                  size="small"
                  checked={followVehicle}
                  onChange={(e) => onFollowSwitchChange(e.target.checked)}
                  color="success"
                  inputProps={{ "aria-label": GPS_STRINGS.controls.followVehicle }}
                />
              </Box>
            )}
          </Box>

          <Typography variant="body2" fontWeight={800} color="#0f172a" fontSize="0.88rem">
            {headline}
          </Typography>

          {placeName && isMoving && !isNoSignal && !isTrackerOffline && (
            <Typography variant="caption" fontWeight={600} color="#334155" fontSize="0.75rem">
              {placeName}
            </Typography>
          )}
        </div>

        {(isTrackerOffline || (streamStatus === "error" && latestPoint?.time)) && (
          <Box
            role="alert"
            sx={{
              bgcolor: "#fef2f2",
              border: "1px solid #fecaca",
              borderRadius: 2,
              px: 1.5,
              py: 0.75,
              display: "flex",
              alignItems: "center",
              gap: 1,
            }}
          >
            <OfflineIcon sx={{ fontSize: 16, color: "#b91c1c", flexShrink: 0 }} />
            <Typography variant="caption" fontWeight={700} color="#7f1d1d" fontSize="0.75rem">
              {GPS_STRINGS.states.offlineBanner(
                formatShortDateTimeIST(latestPoint.time),
                placeName
              )}
            </Typography>
          </Box>
        )}
      </Box>
    );
  }

  // Completed Trip Headline (never shows current speed, Engine ON, or Last ping)
  const deliveredDate = formatShortDateTimeIST(tripWindow?.end || latestPoint?.time);

  return (
    <div className="gps-status-card" role="status">
      <Box display="flex" alignItems="center" justifyContent="space-between" gap={1} flexWrap="wrap">
        <Chip
          size="small"
          label={GPS_STRINGS.badges.delivered}
          sx={{
            height: 22,
            fontSize: "0.75rem",
            fontWeight: 800,
            bgcolor: "#1d4ed8",
            color: "#ffffff",
          }}
        />
        <Typography variant="caption" fontWeight={600} color="#475569" fontSize="0.75rem">
          {updatedText}
        </Typography>
      </Box>

      <Typography variant="body2" fontWeight={800} color="#0f172a" fontSize="0.88rem">
        {GPS_STRINGS.headlines.delivered(deliveredDate)}
      </Typography>
      {(tripWindow?.endSource?.toLowerCase().includes("6-offloaded missing") ||
        tripWindow?.endSource?.toLowerCase().includes("last gps point")) && (
        <Typography variant="caption" fontWeight={600} color="#64748b" fontSize="0.72rem">
          {tripWindow?.startSource === "1-Loaded"
            ? "Offload time not recorded — calculated up to 4 days from 1-Loaded"
            : "Offload time not recorded — calculated up to 4 days from LR date"}
        </Typography>
      )}
    </div>
  );
}
