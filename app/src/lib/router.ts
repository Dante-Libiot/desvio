import type { LonLat, RouteResult } from "./types";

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

  init(url: string, radio?: number) {
    return this.pedir<{ N: number; E: number }>({ tipo: "init", url, radio });
  }

  ruta(stops: LonLat[], q: number, qOpciones: number[]) {
    return this.pedir<RouteResult>({ tipo: "ruta", stops, q, qOpciones });
  }

  criticos(q: number) {
    return this.pedir<GeoJSON.FeatureCollection>({ tipo: "criticos", q });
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
