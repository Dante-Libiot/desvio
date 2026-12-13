export type LonLat = [number, number];

export interface Metrics {
  tiempo: number; // s
  largo: number; // m
  siniestros: number;
  delitos: number; // eventos STOP x km recorrido
  criticos: number; // tramos críticos (q = 1 %) en la ruta
}

export interface QSummary {
  q: number;
  metrics: Metrics;
  sinAlternativa: number; // tramos entre paradas sin ruta sin críticos
}

export interface RouteResult {
  stops: LonLat[]; // paradas ajustadas a la red
  q: number;
  rapida: Metrics;
  segura: Metrics;
  sinAlternativa: number;
  geomRapida: LonLat[][]; // una polilínea por tramo entre paradas
  geomSegura: LonLat[][];
  porQ: QSummary[];
  sinRuta: number; // tramos entre paradas sin ningún camino en la red
}

export interface Meta {
  nombre: string;
  demo?: boolean;
  bbox: [number, number, number, number];
  nodos: number;
  arcos: number;
  tramos: number;
  q_base: number;
  q_opciones: number[];
  radio_acceso?: number;
  stop: { desde: string; hasta: string; capas: string[] };
  conaset: { periodo: string; jornada: [number, number] };
  generado: string;
}

export interface Stop {
  id: string;
  label: string;
  pos: LonLat;
}

export interface Lugar {
  id: string;
  nombre: string;
  tipo: "casa" | "bodega" | "trabajo" | "otro";
  lon: number;
  lat: number;
}
