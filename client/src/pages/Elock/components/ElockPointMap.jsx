import React, { useEffect, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import { loadGoogleMapsApi, getGoogleMapOptionsForStyle } from "../../../utils/googleMapsLoader";

/**
 * Lightweight Google Maps single-point map with interactive InfoWindow popup
 * replacing Leaflet MapContainer/TileLayer in ElockGPSOperation.
 */
export default function ElockPointMap({
  lat,
  lng,
  zoom = 15,
  title = "",
  popupLines = [],
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const markerRef = useRef(null);
  const infoRef = useRef(null);
  const [mapError, setMapError] = useState("");

  useEffect(() => {
    const el = containerRef.current;
    const numLat = Number(lat);
    const numLng = Number(lng);
    if (!el || !Number.isFinite(numLat) || !Number.isFinite(numLng)) return undefined;

    let cancelled = false;

    loadGoogleMapsApi(process.env.REACT_APP_GOOGLE_MAPS_API_KEY)
      .then((gMaps) => {
        if (cancelled || !containerRef.current) return;

        const pos = { lat: numLat, lng: numLng };
        if (!mapRef.current) {
          const map = new gMaps.Map(containerRef.current, {
            center: pos,
            zoom,
            ...getGoogleMapOptionsForStyle("day"),
            streetViewControl: false,
            fullscreenControl: true,
            mapTypeControl: true,
          });
          const marker = new gMaps.Marker({
            position: pos,
            map,
            title,
          });
          const info = new gMaps.InfoWindow();
          marker.addListener("click", () => {
            info.open({ anchor: marker, map });
          });
          mapRef.current = map;
          markerRef.current = marker;
          infoRef.current = info;
        } else {
          mapRef.current.panTo(pos);
          markerRef.current?.setPosition(pos);
          markerRef.current?.setTitle(title);
        }

        if (infoRef.current) {
          const safeTitle = String(title || "").replace(/</g, "&lt;");
          const safeRows = popupLines
            .filter(Boolean)
            .map(
              (line) =>
                `<div style="font-size:12px;color:#334155;">${String(line).replace(/</g, "&lt;")}</div>`
            )
            .join("");
          infoRef.current.setContent(
            `<div style="min-width:150px;padding:2px;"><div style="font-weight:700;font-size:13px;color:#0f172a;margin-bottom:4px;">${safeTitle}</div>${safeRows}</div>`
          );
        }
      })
      .catch((err) => {
        if (!cancelled) setMapError(err?.message || "Failed to load Google Maps.");
      });

    return () => {
      cancelled = true;
    };
  }, [lat, lng, zoom, title, popupLines]);

  useEffect(() => {
    return () => {
      infoRef.current?.close?.();
      markerRef.current?.setMap?.(null);
      mapRef.current = null;
    };
  }, []);

  if (mapError) {
    return (
      <Box
        sx={{
          height: "100%",
          width: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          bgcolor: "#fef2f2",
          color: "#991b1b",
          p: 2,
          textAlign: "center",
        }}
      >
        <Typography variant="caption" fontWeight={600}>
          {mapError}
        </Typography>
      </Box>
    );
  }

  return <div ref={containerRef} style={{ height: "100%", width: "100%" }} />;
}
