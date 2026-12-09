import React, { useMemo } from "react";
import { Box, Typography } from "@mui/material";
import {
  Description as LrIcon,
  Inventory2 as LoadedIcon,
  LocalShipping as DepartedIcon,
  Toll as TollIcon,
  PauseCircleOutline as HaltIcon,
  Flag as DestIcon,
  CheckCircle as OffloadIcon,
} from "@mui/icons-material";
import {
  extractLoadedStartDate,
  extractOffloadedEndDate,
  formatDurationMinutes,
  formatShortDateTimeIST,
  isLoadedStageLabel,
  parseFlexibleDateTime,
} from "./gpsMath";
import { GPS_STRINGS } from "./gpsStrings";

const extractPreloadedTolls = (row) => {
  const candidates =
    row?.toll_checkpoints ||
    row?.tollCheckpoints ||
    row?.tollData?.checkpoints ||
    row?.ldb?.checkpoints ||
    row?.ldb_checkpoints;
  if (!Array.isArray(candidates)) return [];
  return candidates
    .map((c, idx) => {
      const name = c.tollPlazaName || c.name || c.plazaName || c.location;
      const dt = parseFlexibleDateTime(c.timestamp || c.crossingTime || c.date, c.time);
      if (!name || !dt) return null;
      return {
        id: `toll-${idx}-${dt.getTime()}`,
        type: "toll",
        label: GPS_STRINGS.timeline.tollCrossed(name),
        timeMs: dt.getTime(),
        timeIso: dt.toISOString(),
        lat: c.lat ?? c.latitude ?? null,
        lng: c.lng ?? c.longitude ?? null,
      };
    })
    .filter(Boolean);
};

/**
 * Vertical milestone timeline assembled strictly from existing client/transport data
 * (LR created, departed, any already-loaded LDB tolls, 15m+ halts, destination, 6-Offloaded).
 */
export default function TripTimeline({
  row,
  isCompleted,
  snapshot,
  longHalts = [],
  trackingHistory = [],
  destLabel,
  getPlaceLabel,
  onFocusCoords,
}) {
  const milestones = useMemo(() => {
    const items = [];

    // 1. LR Created
    const rawLr =
      row?.tr_createdAt ||
      row?.lr_generated_at ||
      row?.lr_created_at ||
      row?.tr_generated_at ||
      row?.lr_date;
    const lrDate = parseFlexibleDateTime(rawLr);
    if (lrDate) {
      items.push({
        id: "lr-created",
        type: "lr",
        label: GPS_STRINGS.timeline.lrCreated,
        timeMs: lrDate.getTime(),
        timeIso: lrDate.toISOString(),
      });
    }

    // 1b. 1-Loaded (GPS trip start milestone)
    const loadedDate =
      extractLoadedStartDate(trackingHistory) ||
      parseFlexibleDateTime(row?.loaded_at) ||
      (isLoadedStageLabel(row?.tracking_status)
        ? parseFlexibleDateTime(row?.tracking_status_date)
        : null);
    if (loadedDate) {
      items.push({
        id: "loaded-start",
        type: "loaded",
        label: GPS_STRINGS.timeline.loaded,
        timeMs: loadedDate.getTime(),
        timeIso: loadedDate.toISOString(),
      });
    }

    // 2. Departed (first moving point)
    if (snapshot?.firstMovingPoint?.time) {
      const depDate = new Date(snapshot.firstMovingPoint.time);
      if (!isNaN(depDate.getTime())) {
        items.push({
          id: "departed",
          type: "departed",
          label: GPS_STRINGS.timeline.departed,
          timeMs: depDate.getTime(),
          timeIso: depDate.toISOString(),
          lat: snapshot.firstMovingPoint.lat,
          lng: snapshot.firstMovingPoint.lng,
        });
      }
    }

    // 3. Already-loaded LDB toll crossings (skip cleanly if not preloaded)
    const loadedTolls = extractPreloadedTolls(row);
    items.push(...loadedTolls);

    // 4. Long halts (>= 15 min)
    for (const halt of longHalts) {
      const hDate = new Date(halt.time);
      if (isNaN(hDate.getTime())) continue;
      const place = getPlaceLabel ? getPlaceLabel(halt.lat, halt.lng, false) : "";
      items.push({
        id: halt.id,
        type: "halt",
        label: GPS_STRINGS.timeline.longHalt(place, formatDurationMinutes(halt.durationMin)),
        timeMs: hDate.getTime(),
        timeIso: halt.time,
        lat: halt.lat,
        lng: halt.lng,
      });
    }

    // 5. Reached destination (Completed trips)
    if (isCompleted && snapshot?.latestPoint?.time) {
      const reachDate = new Date(snapshot.latestPoint.time);
      if (!isNaN(reachDate.getTime())) {
        items.push({
          id: "reached-dest",
          type: "dest",
          label: GPS_STRINGS.timeline.reachedDest(destLabel),
          timeMs: reachDate.getTime(),
          timeIso: snapshot.latestPoint.time,
          lat: snapshot.latestPoint.lat,
          lng: snapshot.latestPoint.lng,
        });
      }
    }

    // 6. 6-Offloaded from /transport/tracking-history
    const offDate = extractOffloadedEndDate(trackingHistory);
    if (offDate) {
      items.push({
        id: "offloaded",
        type: "offload",
        label: GPS_STRINGS.timeline.offloaded,
        timeMs: offDate.getTime(),
        timeIso: offDate.toISOString(),
      });
    }

    items.sort((a, b) => a.timeMs - b.timeMs);
    return items;
  }, [row, isCompleted, snapshot, longHalts, trackingHistory, destLabel, getPlaceLabel]);

  const iconForType = (type) => {
    switch (type) {
      case "lr":
        return <LrIcon sx={{ fontSize: 15, color: "#475569" }} />;
      case "loaded":
        return <LoadedIcon sx={{ fontSize: 15, color: "#0284c7" }} />;
      case "departed":
        return <DepartedIcon sx={{ fontSize: 15, color: "#047857" }} />;
      case "toll":
        return <TollIcon sx={{ fontSize: 15, color: "#0369a1" }} />;
      case "halt":
        return <HaltIcon sx={{ fontSize: 15, color: "#b45309" }} />;
      case "dest":
        return <DestIcon sx={{ fontSize: 15, color: "#1d4ed8" }} />;
      case "offload":
      default:
        return <OffloadIcon sx={{ fontSize: 15, color: "#047857" }} />;
    }
  };

  return (
    <div className="gps-timeline-card">
      <Typography variant="caption" fontWeight={800} color="#0f172a" fontSize="0.75rem">
        {GPS_STRINGS.timeline.heading}
      </Typography>

      {milestones.length === 0 ? (
        <Typography variant="caption" color="#475569" fontSize="0.75rem" mt={0.5}>
          {GPS_STRINGS.timeline.empty}
        </Typography>
      ) : (
        <div className="gps-timeline-list">
          {milestones.map((m, idx) => {
            const clickable = m.lat != null && m.lng != null && onFocusCoords;
            const Wrapper = clickable ? "button" : "div";
            return (
              <Wrapper
                key={m.id}
                {...(clickable
                  ? {
                      type: "button",
                      onClick: () => onFocusCoords(m.lat, m.lng),
                      "aria-label": `${m.label} at ${formatShortDateTimeIST(m.timeIso)} IST`,
                    }
                  : {})}
                className={`gps-timeline-item ${clickable ? "is-clickable" : ""}`}
              >
                <div className="timeline-rail">
                  <span className="timeline-icon-dot">{iconForType(m.type)}</span>
                  {idx < milestones.length - 1 && <span className="timeline-line" />}
                </div>
                <Box minWidth={0} flex={1} pb={idx < milestones.length - 1 ? 1.1 : 0}>
                  <Typography variant="caption" fontWeight={700} color="#0f172a" fontSize="0.76rem" display="block">
                    {m.label}
                  </Typography>
                  <Typography variant="caption" color="#475569" fontSize="0.75rem" fontWeight={500}>
                    {formatShortDateTimeIST(m.timeIso)} IST
                  </Typography>
                </Box>
              </Wrapper>
            );
          })}
        </div>
      )}
    </div>
  );
}
