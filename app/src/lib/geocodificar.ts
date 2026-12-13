// Búsqueda de direcciones sobre OpenStreetMap.
// Primero Photon (rápido, pensado para autocompletar); si no responde a tiempo
// se usa Nominatim por el resto de la sesión, respetando su límite de una
// consulta por segundo.
import type { LonLat } from "./types";

export interface Sugerencia { nombre: string; detalle: string; pos: LonLat }

const ESPERA = 3500; // ms antes de dar por caído a Photon
const SANTIAGO: [number, number, number, number] = [-70.87, -33.66, -70.45, -33.29];
let photonCaido = false;
let ultimaNominatim = 0;
let cola: Promise<unknown> = Promise.resolve();
const cache = new Map<string, string | null>();

async function pedir(url: string, ms = ESPERA) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

/** Nominatim admite una consulta por segundo: las pone en fila. */
function nominatim<T>(url: string): Promise<T> {
  const tarea = cola.then(async () => {
    const espera = ultimaNominatim + 1100 - Date.now();
    if (espera > 0) await new Promise((r) => setTimeout(r, espera));
    ultimaNominatim = Date.now();
    return pedir(url, 8000) as Promise<T>;
  });
  cola = tarea.catch(() => undefined);
  return tarea;
}

type Dir = Record<string, string | undefined>;
const calleDe = (a: Dir) => [a.road ?? a.pedestrian ?? a.footway, a.house_number].filter(Boolean).join(" ");
const comunaDe = (a: Dir) => a.city_district ?? a.suburb ?? a.city ?? a.town ?? a.village;

export async function buscar(texto: string, bbox: [number, number, number, number] | null): Promise<Sugerencia[]> {
  const b = bbox ?? SANTIAGO;
  if (!photonCaido) {
    try {
      const j = await pedir(`https://photon.komoot.io/api/?q=${encodeURIComponent(texto)}&limit=5&bbox=${b.join(",")}`);
      return (j.features ?? []).map((f: { properties: Record<string, string>; geometry: { coordinates: LonLat } }) => {
        const pr = f.properties;
        const calle = [pr.street, pr.housenumber].filter(Boolean).join(" ");
        return { nombre: pr.name ?? (calle || "Sin nombre"), detalle: [pr.name ? calle : "", pr.district, pr.city].filter(Boolean).join(", "), pos: f.geometry.coordinates };
      });
    } catch { photonCaido = true; }
  }
  const j = await nominatim<{ lon: string; lat: string; name?: string; address?: Dir }[]>(
    `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&countrycodes=cl&bounded=1&accept-language=es&viewbox=${b[0]},${b[3]},${b[2]},${b[1]}&q=${encodeURIComponent(texto)}`);
  const vistos = new Set<string>();
  return j.flatMap((x) => {
    const a = x.address ?? {};
    const calle = calleDe(a);
    const nombre = x.name || calle || "Sin nombre";
    const detalle = [nombre !== calle ? calle : "", comunaDe(a)].filter(Boolean).join(", ");
    const k = nombre + "|" + detalle;
    if (vistos.has(k)) return [];
    vistos.add(k);
    return [{ nombre, detalle, pos: [+x.lon, +x.lat] as LonLat }];
  });
}

/** Nombre legible de un punto, o null si no se pudo obtener. */
export async function nombreDe([lon, lat]: LonLat): Promise<string | null> {
  const k = `${lon.toFixed(4)},${lat.toFixed(4)}`;
  if (cache.has(k)) return cache.get(k)!;
  let nombre: string | null = null;
  try {
    if (!photonCaido) {
      try {
        const p = (await pedir(`https://photon.komoot.io/reverse?lon=${lon}&lat=${lat}&limit=1`)).features?.[0]?.properties;
        nombre = p ? [[p.street, p.housenumber].filter(Boolean).join(" ") || p.name, p.district || p.city].filter(Boolean).join(", ") || null : null;
        cache.set(k, nombre);
        return nombre;
      } catch { photonCaido = true; }
    }
    const j = await nominatim<{ name?: string; address?: Dir }>(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=es&lat=${lat}&lon=${lon}`);
    const a = j.address ?? {};
    nombre = [calleDe(a) || j.name, comunaDe(a)].filter(Boolean).join(", ") || null;
  } catch { nombre = null; }
  cache.set(k, nombre);
  return nombre;
}
