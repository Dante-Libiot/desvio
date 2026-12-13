"use client";

import maplibregl, { type GeoJSONSource, type Map as MLMap } from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { LonLat, Stop } from "../lib/types";

const COLOR = {
  rapida: "#5b6166",
  segura: "#0f6e46",
  vial: "#e3a008",
  delito: "#b3261e",
};

const ESTILO: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    base: {
      type: "raster",
      tiles: ["a", "b", "c", "d"].map((s) => `https://${s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}@2x.png`),
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · © <a href="https://carto.com/attributions">CARTO</a> · Delitos: STOP Carabineros · Siniestros: CONASET',
    },
  },
  layers: [
    { id: "fondo", type: "background", paint: { "background-color": "#e9ece7" } },
    { id: "base", type: "raster", source: "base", paint: { "raster-saturation": -0.7, "raster-contrast": -0.05 } },
  ],
};

const vacio = (): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features: [] });

function lineas(geoms: LonLat[][]): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection",
    features: geoms.filter((g) => g.length > 1).map((g) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: g } })) };
}

interface Props {
  bbox: [number, number, number, number] | null;
  stops: Stop[];
  casa: LonLat | null;
  geomRapida: LonLat[][];
  geomSegura: LonLat[][];
  criticos: GeoJSON.FeatureCollection | null;
  hexagonos: GeoJSON.FeatureCollection | null;
  verCriticos: boolean;
  verDelitos: boolean;
  onClick: (pos: LonLat) => void;
  onMover: (id: string, pos: LonLat) => void;
}

export default function MapView(p: Props) {
  const div = useRef<HTMLDivElement>(null);
  const mapa = useRef<MLMap | null>(null);
  const listo = useRef(false);
  const marcadores = useRef<maplibregl.Marker[]>([]);
  const props = useRef(p);
  props.current = p;

  useEffect(() => {
    if (!div.current) return;
    const m = new maplibregl.Map({
      container: div.current, style: ESTILO, center: [-70.65, -33.45], zoom: 11.3, minZoom: 9.5, maxZoom: 18,
      attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
    });
    m.touchZoomRotate.disableRotation();
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    m.on("load", () => {
      m.addSource("hex", { type: "geojson", data: vacio() });
      m.addLayer({ id: "hex-calor", type: "heatmap", source: "hex", maxzoom: 14,
        layout: { visibility: "none" },
        paint: {
          "heatmap-weight": ["interpolate", ["linear"], ["get", "total"], 0, 0, 40, 1],
          "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 13, 22],
          "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 13, 1.2],
          "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(179,38,30,0)", 0.3, "rgba(179,38,30,0.18)", 0.7, "rgba(179,38,30,0.45)", 1, "rgba(120,20,15,0.7)"],
          "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, 1, 14, 0],
        } });
      m.addLayer({ id: "hex-puntos", type: "circle", source: "hex", minzoom: 12.5,
        layout: { visibility: "none" },
        paint: {
          "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 13, 5, 16, 34],
          "circle-color": "#b3261e",
          "circle-opacity": ["interpolate", ["linear"], ["get", "total"], 1, 0.06, 10, 0.2, 40, 0.42, 120, 0.6],
          "circle-stroke-width": 0,
        } });
      m.addSource("criticos", { type: "geojson", data: vacio() });
      m.addLayer({ id: "criticos", type: "line", source: "criticos",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: {
          "line-color": ["match", ["get", "tipo"], "vial", COLOR.vial, COLOR.delito],
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.4, 15, 4.5],
          "line-opacity": 0.85,
        } });
      m.addSource("rapida", { type: "geojson", data: vacio() });
      m.addSource("segura", { type: "geojson", data: vacio() });
      m.addLayer({ id: "rapida-borde", type: "line", source: "rapida", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 13] } });
      m.addLayer({ id: "rapida", type: "line", source: "rapida", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLOR.rapida, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 8], "line-dasharray": [1.4, 1.1] } });
      m.addLayer({ id: "segura-borde", type: "line", source: "segura", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 7, 16, 14] } });
      m.addLayer({ id: "segura", type: "line", source: "segura", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLOR.segura, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 9] } });
      listo.current = true;
      sincronizar();
    });
    m.on("click", (e) => props.current.onClick([e.lngLat.lng, e.lngLat.lat]));
    m.getCanvas().style.cursor = "crosshair";
    mapa.current = m;
    return () => { m.remove(); mapa.current = null; listo.current = false; };
  }, []);

  function sincronizar() {
    const m = mapa.current;
    if (!m || !listo.current) return;
    const q = props.current;
    (m.getSource("rapida") as GeoJSONSource).setData(lineas(q.geomRapida));
    (m.getSource("segura") as GeoJSONSource).setData(lineas(q.geomSegura));
    (m.getSource("criticos") as GeoJSONSource).setData(q.criticos ?? vacio());
    (m.getSource("hex") as GeoJSONSource).setData(q.hexagonos ?? vacio());
    m.setLayoutProperty("criticos", "visibility", q.verCriticos ? "visible" : "none");
    for (const id of ["hex-calor", "hex-puntos"]) m.setLayoutProperty(id, "visibility", q.verDelitos ? "visible" : "none");
  }

  useEffect(sincronizar, [p.geomRapida, p.geomSegura, p.criticos, p.hexagonos, p.verCriticos, p.verDelitos]);

  // Marcadores de paradas (arrastrables)
  useEffect(() => {
    const m = mapa.current;
    if (!m) return;
    marcadores.current.forEach((mk) => mk.remove());
    marcadores.current = p.stops.map((s) => {
      const el = document.createElement("div");
      const esCasa = !!p.casa && Math.abs(p.casa[0] - s.pos[0]) < 1e-6 && Math.abs(p.casa[1] - s.pos[1]) < 1e-6;
      el.className = "pin" + (esCasa ? " casa" : "");
      el.textContent = s.label;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", `Parada ${s.label}`);
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(s.pos).addTo(m);
      mk.on("dragend", () => { const ll = mk.getLngLat(); props.current.onMover(s.id, [ll.lng, ll.lat]); });
      return mk;
    });
  }, [p.stops, p.casa]);

  // Encuadrar la ruta cuando cambia
  useEffect(() => {
    const m = mapa.current;
    const pts = [...p.geomSegura.flat(), ...p.geomRapida.flat()];
    if (!m || pts.length < 2) return;
    const b = pts.reduce((bb, c) => bb.extend(c as [number, number]), new maplibregl.LngLatBounds(pts[0] as [number, number], pts[0] as [number, number]));
    const angosto = window.matchMedia("(max-width: 860px)").matches;
    m.fitBounds(b, { padding: angosto ? 40 : { top: 60, bottom: 60, left: 60, right: 60 }, maxZoom: 16, duration: 600 });
  }, [p.geomSegura, p.geomRapida]);

  useEffect(() => {
    if (mapa.current && p.bbox) mapa.current.setMaxBounds([[p.bbox[0] - 0.08, p.bbox[1] - 0.08], [p.bbox[2] + 0.08, p.bbox[3] + 0.08]]);
  }, [p.bbox]);

  return <div ref={div} style={{ position: "absolute", inset: 0 }} aria-label="Mapa del Gran Santiago" />;
}
