import React, { useState } from "react";
import { Box, Typography, Collapse, Button } from "@mui/material";
import {
  KeyboardArrowDown as ExpandArrowIcon,
  KeyboardArrowUp as CollapseArrowIcon,
  PauseCircleOutline as HaltIcon,
} from "@mui/icons-material";
import { formatDurationMinutes, formatTimeRangeIST } from "./gpsMath";
import { GPS_STRINGS } from "./gpsStrings";

const INITIAL_VISIBLE_HALTS = 5;

/**
 * Client-focused Halts list:
 * - Main list counts & displays only halts >= CLIENT_LONG_HALT_MIN_MINUTES (15m)
 * - Short stops (2-14m) remain accessible behind an expandable "All stops" button
 * - Zero nested scrollbars; clickable rows fly the map to the halt
 */
export default function TripEventsList({
  longHalts = [],
  shortStops = [],
  expanded,
  onToggleExpanded,
  onFocusEvent,
  getPlaceLabel,
}) {
  const [showShortStops, setShowShortStops] = useState(false);
  const [showAllLong, setShowAllLong] = useState(false);

  const visibleLong = showAllLong ? longHalts : longHalts.slice(0, INITIAL_VISIBLE_HALTS);
  const hasMoreLong = longHalts.length > INITIAL_VISIBLE_HALTS;

  return (
    <div className="gps-events-card">
      <button
        type="button"
        className="gps-events-header"
        aria-expanded={expanded}
        aria-label={`${GPS_STRINGS.halts.heading(longHalts.length)}. ${
          expanded ? "Hide" : "Show"
        }`}
        onClick={onToggleExpanded}
      >
        <Typography
          variant="caption"
          sx={{ fontWeight: 800, color: "#0f172a", fontSize: "0.75rem" }}
        >
          {GPS_STRINGS.halts.heading(longHalts.length)}
        </Typography>

        <Box display="flex" alignItems="center" gap={0.4}>
          <Typography
            variant="caption"
            sx={{ fontSize: "0.75rem", color: "#475569", fontWeight: 600 }}
          >
            {expanded ? "Hide" : "Show"}
          </Typography>
          {expanded ? (
            <CollapseArrowIcon fontSize="small" sx={{ color: "#334155" }} />
          ) : (
            <ExpandArrowIcon fontSize="small" sx={{ color: "#334155" }} />
          )}
        </Box>
      </button>

      <Collapse in={expanded}>
        <div className="gps-events-list">
          {longHalts.length === 0 ? (
            <Box p={1.5} textAlign="center">
              <Typography variant="caption" color="#475569" fontWeight={600} fontSize="0.75rem">
                {GPS_STRINGS.halts.noneLong}
              </Typography>
            </Box>
          ) : (
            <>
              {visibleLong.map((halt) => {
                const place = getPlaceLabel ? getPlaceLabel(halt.lat, halt.lng, false) : "";
                const dur = formatDurationMinutes(halt.durationMin);
                const range = formatTimeRangeIST(halt.time, halt.endTime);
                const line = GPS_STRINGS.halts.rowFormat(place, dur, range);
                return (
                  <button
                    key={halt.id}
                    type="button"
                    className="gps-event-row"
                    onClick={() => onFocusEvent(halt)}
                    aria-label={`View ${line} on map`}
                    title="Tap to locate halt on map"
                  >
                    <Box display="flex" alignItems="center" gap={0.8} minWidth={0}>
                      <HaltIcon sx={{ fontSize: 17, color: "#b45309", flexShrink: 0 }} />
                      <Typography
                        variant="caption"
                        fontWeight={700}
                        color="#0f172a"
                        fontSize="0.75rem"
                      >
                        {line}
                      </Typography>
                    </Box>
                  </button>
                );
              })}

              {hasMoreLong && (
                <Box px={1.2} py={0.6} textAlign="center" borderTop="1px solid #f1f5f9">
                  <Button
                    size="small"
                    variant="text"
                    onClick={() => setShowAllLong((prev) => !prev)}
                    sx={{ textTransform: "none", fontSize: "0.75rem", fontWeight: 700, minHeight: 38 }}
                  >
                    {showAllLong ? "Show fewer halts" : `Show all ${longHalts.length} halts`}
                  </Button>
                </Box>
              )}
            </>
          )}

          {shortStops.length > 0 && (
            <Box px={1.2} py={0.75} borderTop="1px solid #e2e8f0" bgcolor="#f8fafc">
              <Button
                size="small"
                variant="text"
                onClick={() => setShowShortStops((s) => !s)}
                aria-expanded={showShortStops}
                sx={{
                  textTransform: "none",
                  fontSize: "0.75rem",
                  fontWeight: 700,
                  color: "#475569",
                  minHeight: 38,
                  width: "100%",
                  justifyContent: "space-between",
                }}
              >
                <span>
                  {showShortStops
                    ? GPS_STRINGS.halts.hideAllStops
                    : GPS_STRINGS.halts.allStopsToggle(shortStops.length)}
                </span>
                {showShortStops ? (
                  <CollapseArrowIcon fontSize="small" />
                ) : (
                  <ExpandArrowIcon fontSize="small" />
                )}
              </Button>

              <Collapse in={showShortStops}>
                <Box mt={0.5}>
                  {shortStops.map((stop) => {
                    const place = getPlaceLabel ? getPlaceLabel(stop.lat, stop.lng, false) : "";
                    const dur = formatDurationMinutes(stop.durationMin);
                    const range = formatTimeRangeIST(stop.time, stop.endTime);
                    const line = GPS_STRINGS.halts.shortStopFormat(place, dur, range);
                    return (
                      <button
                        key={stop.id}
                        type="button"
                        className="gps-event-row"
                        onClick={() => onFocusEvent(stop)}
                        aria-label={`View ${line} on map`}
                      >
                        <Typography variant="caption" color="#334155" fontWeight={600} fontSize="0.75rem">
                          {line}
                        </Typography>
                      </button>
                    );
                  })}
                </Box>
              </Collapse>
            </Box>
          )}
        </div>
      </Collapse>
    </div>
  );
}
