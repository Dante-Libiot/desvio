"use client";

import maplibregl, { type GeoJSONSource, type Map as MLMap } from "maplibre-gl";
import { useEffect, useRef } from "react";
import type { LonLat, Stop } from "../lib/types";

const COLOR = {
  rapida: "#5b6166",
  referencia: "#7a3fc2",
  segura: "#0f6e46",
  vial: "#e3a008",
  delito: "#b3261e",
};

const URL_ESTILO = "https://tiles.openfreemap.org/styles/positron";
const ATRIBUCION = "Red vial © OpenStreetMap · Delitos: STOP Carabineros · Siniestros: CONASET";

// Respaldo si el mapa base no responde: solo fondo, las capas de Desvío se ven igual.
const RESPALDO: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "fondo", type: "background", paint: { "background-color": "#e9ece7" } }],
};

async function estiloBase(): Promise<maplibregl.StyleSpecification> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(URL_ESTILO, { signal: ctl.signal });
    clearTimeout(t);
    if (r.ok) return (await r.json()) as maplibregl.StyleSpecification;
  } catch {
    /* sin mapa base */
  }
  return RESPALDO;
}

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
  geomReferencia: LonLat[][];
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
    let cancelado = false;
    let m: MLMap | null = null;
    (async () => {
      const estilo = await estiloBase();
      if (cancelado || !div.current) return;
      m = new maplibregl.Map({
        container: div.current, style: estilo, center: [-70.65, -33.45], zoom: 11.3, minZoom: 9.5, maxZoom: 18,
        attributionControl: { compact: true, customAttribution: ATRIBUCION }, dragRotate: false, pitchWithRotate: false,
      });
      const mapaLocal = m;
      mapaLocal.touchZoomRotate.disableRotation();
      mapaLocal.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
      mapaLocal.once("style.load", () => {
        agregarCapas(mapaLocal);
        listo.current = true;
        sincronizar();
        dibujarMarcadores();
      });
      // Los créditos parten cerrados (botón ⓘ) para no tapar el mapa en pantallas chicas.
      const cerrarCreditos = () => div.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      mapaLocal.once("idle", cerrarCreditos);
      mapaLocal.on("click", (e) => props.current.onClick([e.lngLat.lng, e.lngLat.lat]));
      mapaLocal.getCanvas().style.cursor = "crosshair";
      mapa.current = mapaLocal;
      (window as unknown as { __desvioMapa?: MLMap }).__desvioMapa = mapaLocal;
    })();
    return () => { cancelado = true; m?.remove(); mapa.current = null; listo.current = false; };
  }, []);

  /** El estilo claro de OpenFreeMap deja las calles casi blancas sobre blanco: se oscurecen un poco
   *  para que se lean en pantallas de baja calidad y en capturas comprimidas. */
  function reforzarBase(m: MLMap) {
    const lineas: Record<string, string> = {
      highway_minor: "#c4c7c3", highway_path: "#cfd2ce", highway_major_casing: "#b2b6b1",
      highway_motorway_casing: "#a8ada7", highway_motorway_bridge_casing: "#a8ada7", tunnel_motorway_casing: "#bdc1bb",
      railway: "#bfc3be", railway_transit: "#bfc3be", waterway: "#aebbc0",
    };
    for (const [id, color] of Object.entries(lineas)) if (m.getLayer(id)) m.setPaintProperty(id, "line-color", color);
    for (const id of ["highway-name-minor", "highway-name-major", "highway-name-path"]) if (m.getLayer(id)) m.setPaintProperty(id, "text-color", "#4a4f54");
    if (m.getLayer("water")) m.setPaintProperty("water", "fill-color", "#b9c8cf");
    if (m.getLayer("park")) m.setPaintProperty("park", "fill-color", "#dbe5d6");
  }

  function agregarCapas(m: MLMap) {
    try { reforzarBase(m); } catch { /* el respaldo no tiene esas capas */ }
    // Las capas de riesgo van bajo los nombres de calles; las rutas, encima de todo.
    const etiquetas = m.getStyle().layers?.find((l) => l.type === "symbol")?.id;
    m.addSource("hex", { type: "geojson", data: vacio() });
    m.addLayer({ id: "hex-calor", type: "heatmap", source: "hex", maxzoom: 14,
      layout: { visibility: "none" },
      paint: {
        "heatmap-weight": ["interpolate", ["linear"], ["get", "total"], 0, 0, 40, 1],
        "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 9, 6, 13, 22],
        "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 9, 0.6, 13, 1.2],
        "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(179,38,30,0)", 0.3, "rgba(179,38,30,0.18)", 0.7, "rgba(179,38,30,0.45)", 1, "rgba(120,20,15,0.7)"],
        "heatmap-opacity": ["interpolate", ["linear"], ["zoom"], 12.5, 1, 14, 0],
      } }, etiquetas);
    m.addLayer({ id: "hex-puntos", type: "circle", source: "hex", minzoom: 12.5,
      layout: { visibility: "none" },
      paint: {
        "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 13, 5, 16, 34],
        "circle-color": "#b3261e",
        "circle-opacity": ["interpolate", ["linear"], ["get", "total"], 1, 0.06, 10, 0.2, 40, 0.42, 120, 0.6],
        "circle-stroke-width": 0,
      } }, etiquetas);
    m.addSource("criticos", { type: "geojson", data: vacio() });
    m.addLayer({ id: "criticos", type: "line", source: "criticos",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["match", ["get", "tipo"], "vial", COLOR.vial, COLOR.delito],
        "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.4, 15, 4.5],
        "line-opacity": 0.85,
      } }, etiquetas);
    m.addSource("rapida", { type: "geojson", data: vacio() });
    m.addSource("segura", { type: "geojson", data: vacio() });
    m.addLayer({ id: "rapida-borde", type: "line", source: "rapida", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 13] } });
    m.addLayer({ id: "rapida", type: "line", source: "rapida", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": COLOR.rapida, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 16, 8], "line-dasharray": [1.4, 1.1] } });
    m.addSource("referencia", { type: "geojson", data: vacio() });
    m.addLayer({ id: "referencia", type: "line", source: "referencia", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": COLOR.referencia, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 2.5, 16, 5], "line-opacity": 0.9 } });
    m.addLayer({ id: "segura-borde", type: "line", source: "segura", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#fff", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 7, 16, 14] } });
    m.addLayer({ id: "segura", type: "line", source: "segura", layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": COLOR.segura, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 9] } });
  }

  function sincronizar() {
    const m = mapa.current;
    if (!m || !listo.current) return;
    const q = props.current;
    (m.getSource("rapida") as GeoJSONSource).setData(lineas(q.geomRapida));
    (m.getSource("segura") as GeoJSONSource).setData(lineas(q.geomSegura));
    (m.getSource("referencia") as GeoJSONSource).setData(lineas(q.geomReferencia));
    (m.getSource("criticos") as GeoJSONSource).setData(q.criticos ?? vacio());
    (m.getSource("hex") as GeoJSONSource).setData(q.hexagonos ?? vacio());
    m.setLayoutProperty("criticos", "visibility", q.verCriticos ? "visible" : "none");
    for (const id of ["hex-calor", "hex-puntos"]) m.setLayoutProperty(id, "visibility", q.verDelitos ? "visible" : "none");
  }

  useEffect(sincronizar, [p.geomRapida, p.geomSegura, p.geomReferencia, p.criticos, p.hexagonos, p.verCriticos, p.verDelitos]);

  // Marcadores de paradas (arrastrables)
  function dibujarMarcadores() {
    const m = mapa.current;
    if (!m) return;
    const q = props.current;
    marcadores.current.forEach((mk) => mk.remove());
    marcadores.current = q.stops.map((s) => {
      const el = document.createElement("div");
      const esCasa = !!q.casa && Math.abs(q.casa[0] - s.pos[0]) < 1e-6 && Math.abs(q.casa[1] - s.pos[1]) < 1e-6;
      el.className = "pin" + (esCasa ? " casa" : "");
      el.textContent = s.label;
      el.setAttribute("role", "img");
      el.setAttribute("aria-label", `Parada ${s.label}`);
      const mk = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(s.pos).addTo(m);
      mk.on("dragend", () => { const ll = mk.getLngLat(); props.current.onMover(s.id, [ll.lng, ll.lat]); });
      return mk;
    });
  }

  useEffect(dibujarMarcadores, [p.stops, p.casa]);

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
    if (mapa.current && listo.current && p.bbox) mapa.current.setMaxBounds([[p.bbox[0] - 0.08, p.bbox[1] - 0.08], [p.bbox[2] + 0.08, p.bbox[3] + 0.08]]);
  }, [p.bbox]);

  return <div ref={div} style={{ position: "absolute", inset: 0 }} aria-label="Mapa del Gran Santiago" />;
}
