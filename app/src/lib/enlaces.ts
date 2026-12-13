// Enlaces de la aplicación: caso compartible (en la parte # de la dirección) y apertura en Google Maps.
import type { LonLat } from "./types";

export const MAX_PARADAS_ENLACE = 26;

/** Paradas y nivel de protección guardados en la dirección actual (#p=lon,lat;lon,lat&q=0.01). */
export function leerCaso(hash: string): { paradas: LonLat[]; q: number | null } {
  const h = new URLSearchParams(hash.replace(/^#/, ""));
  const paradas = (h.get("p") ?? "")
    .split(";")
    .map((s) => s.split(",").map(Number))
    .filter((a) => a.length === 2 && a.every(Number.isFinite) && Math.abs(a[0]) <= 180 && Math.abs(a[1]) <= 90)
    .slice(0, MAX_PARADAS_ENLACE) as LonLat[];
  const q = parseFloat(h.get("q") ?? "");
  return { paradas, q: Number.isFinite(q) ? q : null };
}

export function escribirCaso(paradas: LonLat[], q: number) {
  const hash = paradas.length
    ? `#p=${paradas.map(([lo, la]) => `${lo.toFixed(5)},${la.toFixed(5)}`).join(";")}&q=${q}`
    : "";
  history.replaceState(null, "", location.pathname + location.search + hash);
}

// --- Google Maps ---

const M_LAT = 110540;
const mLon = (lat: number) => 111320 * Math.cos((lat * Math.PI) / 180);

/** Distancia en metros de p al segmento a-b. */
function distSegmento(p: LonLat, a: LonLat, b: LonLat): number {
  const k = mLon(p[1]);
  const px = (p[0] - a[0]) * k, py = (p[1] - a[1]) * M_LAT;
  const bx = (b[0] - a[0]) * k, by = (b[1] - a[1]) * M_LAT;
  const l2 = bx * bx + by * by;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / l2));
  return Math.hypot(px - t * bx, py - t * by);
}

/** Elige hasta `extra` puntos del camino que mejor lo describen (los que más se alejan de la
 *  recta entre los puntos ya elegidos). Los índices `fijos` siempre quedan incluidos. */
export function puntosGuia(camino: LonLat[], fijos: number[], extra: number, minimo = 40): number[] {
  const sel = Array.from(new Set(fijos)).sort((a, b) => a - b);
  for (let k = 0; k < extra; k++) {
    let mejor = -1, md = minimo;
    for (let s = 0; s + 1 < sel.length; s++) {
      for (let i = sel[s] + 1; i < sel[s + 1]; i++) {
        const d = distSegmento(camino[i], camino[sel[s]], camino[sel[s + 1]]);
        if (d > md) { md = d; mejor = i; }
      }
    }
    if (mejor < 0) break;
    sel.push(mejor);
    sel.sort((a, b) => a - b);
  }
  return sel;
}

const coord = ([lo, la]: LonLat) => `${la.toFixed(5)},${lo.toFixed(5)}`;

function urlDirecciones(puntos: LonLat[]): string {
  const p = new URLSearchParams({ api: "1", travelmode: "driving", origin: coord(puntos[0]), destination: coord(puntos[puntos.length - 1]) });
  if (puntos.length > 2) p.set("waypoints", puntos.slice(1, -1).map(coord).join("|"));
  return `https://www.google.com/maps/dir/?${p.toString()}`;
}

/** Google Maps admite 9 puntos intermedios en computador y 3 en navegadores de celular. */
export function limiteIntermedios(): number {
  if (typeof navigator === "undefined") return 9;
  const movil = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile ?? /Mobi|Android/i.test(navigator.userAgent);
  return movil ? 3 : 9;
}

/** Enlace a Google Maps que sigue el desvío: las paradas más algunos puntos de la ruta
 *  para que Google no vuelva a tomar el camino rápido. */
export function enlaceDesvio(tramos: LonLat[][], limite = limiteIntermedios()): { url: string; paradasIncluidas: number; truncado: boolean } | null {
  const legs = tramos.filter((t) => t.length > 1);
  if (legs.length === 0) return null;
  const nParadas = legs.length + 1;
  const tope = limite + 2;
  const uso = Math.min(legs.length, tope - 1); // tramos incluidos
  const camino: LonLat[] = [];
  const fijos: number[] = [];
  legs.slice(0, uso).forEach((t, i) => {
    if (i === 0) fijos.push(0);
    camino.push(...(i === 0 ? t : t.slice(1)));
    fijos.push(camino.length - 1);
  });
  const extra = Math.max(0, tope - (uso + 1));
  const idx = puntosGuia(camino, fijos, extra);
  return { url: urlDirecciones(idx.map((i) => camino[i])), paradasIncluidas: Math.min(nParadas, uso + 1), truncado: uso < legs.length };
}

/** Enlace con solo las paradas, para que Google calcule su propia ruta y se pueda comparar. */
export function enlaceParadas(paradas: LonLat[], limite = limiteIntermedios()): { url: string; paradasIncluidas: number; truncado: boolean } | null {
  if (paradas.length < 2) return null;
  const uso = paradas.slice(0, limite + 2);
  return { url: urlDirecciones(uso), paradasIncluidas: uso.length, truncado: uso.length < paradas.length };
}
