export function duracion(seg: number): string {
  const s = Math.round(Math.abs(seg));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m} min ${r} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

export function extra(seg: number): string {
  if (Math.round(seg) <= 0) return "Sin costo";
  return `+${duracion(seg)}`;
}

export function km(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toLocaleString("es-CL", { maximumFractionDigits: 1 })} km`;
}

export function pct(q: number): string {
  return `${(q * 100).toLocaleString("es-CL", { maximumFractionDigits: 1 })} %`;
}

export function entero(n: number): string {
  return Math.round(n).toLocaleString("es-CL");
}

export function reduccion(antes: number, despues: number): string {
  if (antes <= 0) return "—";
  const r = 100 * (1 - despues / antes);
  const v = Math.abs(r).toLocaleString("es-CL", { maximumFractionDigits: 0 });
  if (Math.round(r) === 0) return "igual";
  return r > 0 ? `−${v} %` : `+${v} %`;
}
