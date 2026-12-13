import type { LonLat, Metrics, RouteResult } from "./types";

type Pendiente = { ok: (v: unknown) => void; err: (e: Error) => void };

/** Envoltorio con promesas para el Web Worker de ruteo. */
export class Router {
  private w: Worker;
  private n = 0;
  private pend = new Map<number, Pendiente>();

  constructor() {
    this.w = new Worker(new URL("../workers/router.worker.ts", import.meta.url));
    this.w.onmessage = (ev) => {
      const { id, ok, data, error } = ev.data;
      const p = this.pend.get(id);
      if (!p) return;
      this.pend.delete(id);
      if (ok) p.ok(data);
      else p.err(new Error(error));
    };
  }

  private pedir<T>(msg: Record<string, unknown>): Promise<T> {
    const id = ++this.n;
    return new Promise<T>((ok, err) => {
      this.pend.set(id, { ok: ok as (v: unknown) => void, err });
      this.w.postMessage({ id, ...msg });
    });
  }

  init(url: string, radio?: number, urlNodos?: string) {
    return this.pedir<{ N: number; E: number; referencia: boolean }>({ tipo: "init", url, radio, urlNodos });
  }

  ruta(stops: LonLat[], q: number, qOpciones: number[]) {
    return this.pedir<RouteResult>({ tipo: "ruta", stops, q, qOpciones });
  }

  criticos(q: number) {
    return this.pedir<GeoJSON.FeatureCollection>({ tipo: "criticos", q });
  }

  referencia(tramos: number[][], q: number) {
    return this.pedir<{ m: Metrics; cobertura: number }>({ tipo: "referencia", tramos, q });
  }

  ajustar(pos: LonLat) {
    return this.pedir<LonLat>({ tipo: "ajustar", pos });
  }

  terminar() {
    this.w.terminate();
  }
}

/** Hexágonos STOP (hex.bin) como GeoJSON de puntos. */
export async function cargarHexagonos(url: string): Promise<GeoJSON.FeatureCollection> {
  const buf = await (await fetch(url)).arrayBuffer();
  const dv = new DataView(buf);
  const n = dv.getUint32(4, true);
  let p = 8;
  const lon = new Float32Array(buf.slice(p, p + n * 4)); p += n * 4;
  const lat = new Float32Array(buf.slice(p, p + n * 4)); p += n * 4;
  const vi = new Uint16Array(buf.slice(p, p + n * 2)); p += n * 2;
  const fu = new Uint16Array(buf.slice(p, p + n * 2)); p += n * 2;
  const hu = new Uint16Array(buf.slice(p, p + n * 2));
  const features: GeoJSON.Feature[] = [];
  for (let i = 0; i < n; i++) {
    const total = vi[i] + fu[i];
    if (total === 0) continue;
    features.push({ type: "Feature", properties: { vi: vi[i], fu: fu[i], hurto: hu[i], total },
      geometry: { type: "Point", coordinates: [lon[i], lat[i]] } });
  }
  return { type: "FeatureCollection", features };
}

export interface RutaOSRM {
  geom: LonLat[];
  segOSRM: number; // tiempo que estima el propio OSRM (s)
  tramos: number[][]; // ids OSM de los nodos de cada tramo entre paradas
}

export interface Referencia extends RutaOSRM {
  m: Metrics; // la misma ruta medida con el modelo de Desvío
}

/** Ruta de un navegador convencional (OSRM, servidor público de demostración).
 *  Una sola consulta para todas las paradas. */
export async function rutaNavegador(stops: LonLat[]): Promise<RutaOSRM> {
  const coords = stops.map(([lo, la]) => `${lo.toFixed(6)},${la.toFixed(6)}`).join(";");
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&annotations=nodes`,
    { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`OSRM respondió ${r.status}`);
  const j = await r.json();
  if (j.code !== "Ok" || !j.routes?.length) throw new Error("OSRM no encontró ruta");
  const ruta = j.routes[0];
  return {
    geom: ruta.geometry.coordinates as LonLat[],
    segOSRM: ruta.duration,
    tramos: ruta.legs.map((l: { annotation?: { nodes?: number[] } }) => l.annotation?.nodes ?? []),
  };
}
