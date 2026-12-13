# -*- coding: utf-8 -*-
"""
Desvío — pipeline del informe final (Gran Santiago).

Ruta de mínimo tiempo para un repartidor de última milla sin pasar por los
tramos críticos (el q % más riesgoso en siniestros o en delitos) del Gran
Santiago. Respecto del avance:

  * Zona: Gran Santiago (recuadro de la descarga STOP), no solo la comuna.
  * Capa delictual: eventos reales de STOP Carabineros por hexágono de 150 m
    (robos con violencia + robos con fuerza, 12 meses). El índice de
    literatura se mantiene solo para validar.
  * q lo elige el usuario: se evalúa una grilla de q y se exporta el grafo
    para que la app web calcule la ruta con cualquier q.
  * Evaluación corregida: los mismos pares para todos los q; si no hay ruta
    sin tramos críticos se usa la rápida (y se informa la factibilidad).
  * Red vial desde el extracto PBF de BBBike (no depende de Overpass).

Uso (en un PC con internet):
    pip install -r requirements.txt
    python pipeline_gran_santiago.py            # corrida completa
    python pipeline_gran_santiago.py --demo     # prueba rápida, grilla sintética

Entradas:
    datos/stop_hex_gran_santiago.json   (hexágonos STOP, ya descargado)
    cache/Santiago.osm.pbf              (se descarga solo; ver URL_PBF)
    cache/siniestros.csv                (se descarga solo desde CONASET)
Salidas:
    resultados/   tablas .csv/.tex y figuras para el informe
    web/          grafo.bin, hex.bin y meta.json para la app
"""
import argparse
import json
import math
import os
import pickle
import struct
import time
import xml.sax.saxutils as sx

import numpy as np
import pandas as pd

# ----------------------------------------------------------------------------
# Parámetros (todos los del modelo están aquí)
# ----------------------------------------------------------------------------
BBOX = (-70.87, -33.66, -70.45, -33.29)      # lon_min, lat_min, lon_max, lat_max (= descarga STOP)
CRS_M = 32719                                # UTM 19S, metros
URL_PBF = "https://download.bbbike.org/osm/bbbike/Santiago/Santiago.osm.pbf"
URL_CONASET = ("https://services3.arcgis.com/vaJl1B5HEzZj7154/arcgis/rest/services/"
               "Base_SINIESTROS_2020_2025/FeatureServer/0/query")
STOP_JSON = os.path.join("datos", "stop_hex_gran_santiago.json")
CAPAS_DELITO = ["EVE_ROB_VI", "EVE_ROB_FU"]  # robos con violencia + robos con fuerza
HEX_RADIO = 75                               # m: hexágono STOP de 150 m de ancho
MUESTREO = 25                                # m entre puntos al promediar hexágonos a lo largo del tramo
HORA_INI, HORA_FIN = 8, 21                   # jornada: 8:00 <= hora < 21:00
SNAP = 25                                    # m, distancia máxima siniestro -> tramo
RADIO_ACCESO = 150                           # m: entorno de la parada cuyo riesgo no se puede evitar (Supuesto 3)
PENALIDAD = 120                              # s que "cuesta" cada arco crítico en el respaldo (se evita si el rodeo cuesta menos)
VEL_DEFECTO = 30                             # km/h si OSM no trae velocidad para ese tipo de vía
# Tiempo realista (sin congestión):
FACTOR_VEL = 0.80                            # velocidad efectiva = 80 % de la máxima (CiDS UDP, Plaza Baquedano 2026)
CICLO, ROJO, SATURACION = 90, 45, 0.5        # s, s, grado de saturación típico de un semáforo urbano
DEMORA_SEMAFORO = ROJO ** 2 / (2 * CICLO * (1 - SATURACION))   # demora uniforme de Webster = 22,5 s
TRAMO_APROX = 40                             # m finales del arco donde se busca el semáforo (aproximación)
DIST_SEMAFORO = 15                           # m: distancia máxima del semáforo al arco
CONGESTION_PUNTA = 1.524                     # tiempo en punta / tiempo sin congestión (TomTom Traffic Index 2025)
Q_BASE = 0.01
Q_SENS = [0.005, 0.01, 0.02, 0.05, 0.10]
N_PARES = 300                                # pares origen-destino de la evaluación
DIST_MIN, DIST_MAX = 1000, 4000              # m en línea recta entre paradas
N_DIAS, N_PARADAS = 40, 25                   # jornadas simuladas y entregas por jornada
RADIO_ZONA = 3000                            # m: un repartidor trabaja una zona, no toda la ciudad
K_BETW = 300                                 # fuentes muestreadas para la betweenness (validación)
RADIO_POI = 150                              # m, radio para contar locales y paraderos (validación)
COEF_LIT = {"betw_z": 1.19, "locales_z": 1.20, "paraderos": 1.017}
SEMILLA = 7
CACHE, OUT, WEB = "cache", "resultados", "web"

DRIVE_EXCLUIR = set("abandoned bicycle bridleway bus_guideway construction corridor cycleway elevator "
                    "escalator footway no path pedestrian planned platform proposed raceway razed "
                    "service steps track".split())
SERVICE_EXCLUIR = set("alley driveway emergency_access parking parking_aisle private".split())


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


# ----------------------------------------------------------------------------
# 1. Datos
# ----------------------------------------------------------------------------
def descargar(url, destino):
    import requests
    if os.path.exists(destino) and os.path.getsize(destino) > 0:
        return destino
    log(f"Descargando {url} ...")
    with requests.get(url, stream=True, timeout=120, headers={"User-Agent": "desvio-udp/1.0"}) as r:
        r.raise_for_status()
        with open(destino + ".part", "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    os.replace(destino + ".part", destino)
    return destino


def es_drive(t):
    h = t.get("highway")
    if not h or h in DRIVE_EXCLUIR:
        return False
    if t.get("area") == "yes" or t.get("access") == "private":
        return False
    if t.get("motor_vehicle") == "no" or t.get("motorcar") == "no":
        return False
    if t.get("service") in SERVICE_EXCLUIR:
        return False
    return True


def leer_pbf(pbf):
    """Filtra del PBF las calles transitables en auto, los locales y los
    paraderos dentro de BBOX. Escribe un .osm XML chico para OSMnx."""
    import osmium
    x0, y0, x1, y1 = BBOX
    pad = 0.01

    def dentro(lon, lat, p=0.0):
        return x0 - p <= lon <= x1 + p and y0 - p <= lat <= y1 + p

    class H(osmium.SimpleHandler):
        def __init__(self):
            super().__init__()
            self.ways, self.nodos, self.locales, self.paraderos = [], {}, [], []

        def node(self, n):
            if not n.location.valid() or not dentro(n.location.lon, n.location.lat):
                return
            if "shop" in n.tags:
                self.locales.append((n.location.lon, n.location.lat))
            if n.tags.get("highway") == "bus_stop":
                self.paraderos.append((n.location.lon, n.location.lat))

        def way(self, w):
            try:
                locs = [(nd.ref, nd.lon, nd.lat) for nd in w.nodes]
            except osmium.InvalidLocationError:
                return
            if len(locs) < 2:
                return
            tags = {t.k: t.v for t in w.tags}
            if "shop" in tags:
                lon = sum(p[1] for p in locs) / len(locs); lat = sum(p[2] for p in locs) / len(locs)
                if dentro(lon, lat):
                    self.locales.append((lon, lat))
            if not es_drive(tags) or not any(dentro(lo, la, pad) for _, lo, la in locs):
                return
            for ref, lo, la in locs:
                self.nodos[ref] = (lo, la)
            self.ways.append((w.id, [p[0] for p in locs], tags))

    h = H()
    log("Leyendo PBF (calles, locales, paraderos)...")
    h.apply_file(pbf, locations=True, idx="flex_mem")
    xml = os.path.join(CACHE, "red_drive.osm")
    with open(xml, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0" encoding="UTF-8"?>\n<osm version="0.6" generator="desvio">\n')
        for ref, (lo, la) in h.nodos.items():
            f.write(f'<node id="{ref}" lat="{la:.7f}" lon="{lo:.7f}"/>\n')
        for wid, refs, tags in h.ways:
            f.write(f'<way id="{wid}">')
            f.write("".join(f'<nd ref="{r}"/>' for r in refs))
            f.write("".join(f'<tag k={sx.quoteattr(k)} v={sx.quoteattr(v)}/>' for k, v in tags.items()))
            f.write("</way>\n")
        f.write("</osm>\n")
    log(f"  {len(h.ways)} vías, {len(h.nodos)} nodos, {len(h.locales)} locales, {len(h.paraderos)} paraderos")
    return xml, h.locales, h.paraderos


def cargar_grafo():
    import osmnx as ox
    from shapely.geometry import box
    pk = os.path.join(CACHE, "grafo.pkl")
    if os.path.exists(pk):
        with open(pk, "rb") as f:
            return pickle.load(f)
    pbf = descargar(URL_PBF, os.path.join(CACHE, "Santiago.osm.pbf"))
    xml, locales, paraderos = leer_pbf(pbf)
    log("Construyendo grafo con OSMnx...")
    G = ox.graph_from_xml(xml, simplify=True, retain_all=True)
    G = ox.truncate.truncate_graph_polygon(G, box(*BBOX), truncate_by_edge=False)
    G = ox.truncate.largest_component(G, strongly=True)
    G = ox.routing.add_edge_speeds(G, fallback=VEL_DEFECTO)
    G = ox.routing.add_edge_travel_times(G)
    datos = (G, locales, paraderos)
    with open(pk, "wb") as f:
        pickle.dump(datos, f)
    return datos


def cargar_semaforos():
    """Nodos highway=traffic_signals de OSM dentro de BBOX (cache/semaforos.csv)."""
    csv = os.path.join(CACHE, "semaforos.csv")
    if not os.path.exists(csv):
        import osmium
        pbf = descargar(URL_PBF, os.path.join(CACHE, "Santiago.osm.pbf"))
        x0, y0, x1, y1 = BBOX

        class H(osmium.SimpleHandler):
            def __init__(self):
                super().__init__()
                self.p = []

            def node(self, n):
                if n.tags.get("highway") == "traffic_signals" and n.location.valid():
                    lo, la = n.location.lon, n.location.lat
                    if x0 <= lo <= x1 and y0 <= la <= y1:
                        self.p.append((lo, la))
        h = H()
        log("Leyendo semáforos del PBF...")
        h.apply_file(pbf)
        pd.DataFrame(h.p, columns=["lon", "lat"]).to_csv(csv, index=False)
    df = pd.read_csv(csv)
    log(f"  semáforos vehiculares: {len(df)}")
    return df


def marcar_semaforos(G, sem):
    """Marca cada arco con semaforo=1 si hay un semáforo a menos de DIST_SEMAFORO m
    de sus últimos TRAMO_APROX m (la aproximación a la intersección), y ajusta
    travel_time = largo / (FACTOR_VEL * velocidad) + DEMORA_SEMAFORO * semaforo."""
    import geopandas as gpd
    import osmnx as ox
    from shapely.ops import substring
    _, e = ox.convert.graph_to_gdfs(G)
    e = e.to_crs(CRS_M)
    fin = [substring(g, max(g.length - TRAMO_APROX, 0), g.length) for g in e.geometry]
    aprox = gpd.GeoDataFrame({"i": range(len(e))}, geometry=fin, crs=CRS_M)
    pts = gpd.GeoDataFrame(geometry=gpd.points_from_xy(sem.lon, sem.lat), crs=4326).to_crs(CRS_M)
    j = gpd.sjoin_nearest(aprox, pts, max_distance=DIST_SEMAFORO, how="inner")
    con = set(j["i"])
    n = 0
    for k, (idx, row) in enumerate(e.iterrows()):
        u, v, key = idx
        d = G[u][v][key]
        sf = 1 if k in con else 0
        n += sf
        d["semaforo"] = sf
        d["travel_time"] = d["length"] / (FACTOR_VEL * d["speed_kph"] / 3.6) + DEMORA_SEMAFORO * sf
    log(f"  arcos con semáforo en la aproximación: {n} de {len(e)}")
    return n


def cargar_siniestros():
    """Siniestros CONASET 2020-2025 dentro de BBOX (cache/siniestros.csv)."""
    import geopandas as gpd
    csv = os.path.join(CACHE, "siniestros.csv")
    if not os.path.exists(csv):
        import requests
        log("Descargando siniestros CONASET 2020-2025 (ArcGIS)...")
        filas, off = [], 0
        while True:
            p = {"where": "1=1", "outFields": "Hora_aprox", "returnGeometry": "true", "outSR": 4326,
                 "geometry": ",".join(map(str, BBOX)), "geometryType": "esriGeometryEnvelope",
                 "inSR": 4326, "spatialRel": "esriSpatialRelIntersects",
                 "resultOffset": off, "resultRecordCount": 2000, "f": "json"}
            for intento in range(5):
                try:
                    r = requests.get(URL_CONASET, params=p, timeout=120).json()
                    break
                except Exception as e:
                    log(f"  reintento CONASET ({type(e).__name__})"); time.sleep(5 * (intento + 1))
            feats = r.get("features", [])
            for f in feats:
                g = f.get("geometry") or {}
                filas.append({"lon": g.get("x"), "lat": g.get("y"), "hora": f["attributes"].get("Hora_aprox")})
            log(f"  {off + len(feats)} siniestros")
            if len(feats) < 2000:
                break
            off += 2000
        pd.DataFrame(filas).to_csv(csv, index=False)
    df = pd.read_csv(csv)
    df["hora"] = pd.to_numeric(df["hora"], errors="coerce")
    df = df.dropna(subset=["lat", "lon"])
    total = len(df)
    df = df[(df["hora"] >= HORA_INI) & (df["hora"] < HORA_FIN)]
    pts = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df["lon"], df["lat"]), crs=4326).to_crs(CRS_M)
    log(f"  siniestros en el recuadro: {total}; en jornada {HORA_INI}-{HORA_FIN} h: {len(pts)}")
    return pts, total


def cargar_stop():
    with open(STOP_JSON, encoding="utf-8") as f:
        d = json.load(f)
    capas = {}
    for k, v in d["capas"].items():
        a = np.array([[float(x) for x in r.split(",")] for r in v["rows"]])
        capas[k] = a
    return d, capas


# ----------------------------------------------------------------------------
# 2. Índice de riesgo por tramo
# ----------------------------------------------------------------------------
def tramos(G):
    """Un registro por tramo físico (calle de doble sentido = un tramo)."""
    import osmnx as ox
    _, e = ox.convert.graph_to_gdfs(G)
    e = e.reset_index()
    e["tramo"] = [tuple(sorted((u, v))) for u, v in zip(e["u"], e["v"])]
    t = e.sort_values("length").drop_duplicates("tramo")[["tramo", "length", "geometry"]]
    return t.set_crs(4326, allow_override=True).to_crs(CRS_M).reset_index(drop=True)


def capa_hex(t, capas, nombres):
    """Eventos STOP del tramo: promedio de los hexágonos (150 m) que atraviesa,
    muestreando un punto cada MUESTREO metros. Un punto fuera de todo
    hexágono con eventos aporta 0."""
    from pyproj import Transformer
    from scipy.spatial import cKDTree
    T = Transformer.from_crs(4326, CRS_M, always_xy=True)
    pts, dueño = [], []
    for i, g in enumerate(t.geometry):
        n = max(2, int(math.ceil(g.length / MUESTREO)) + 1)
        for f in np.linspace(0, 1, n):
            p = g.interpolate(f, normalized=True)
            pts.append((p.x, p.y)); dueño.append(i)
    pts = np.array(pts); dueño = np.array(dueño)
    out = {}
    for k in nombres:
        a = capas[k]
        x, y = T.transform(a[:, 0], a[:, 1])
        d, j = cKDTree(np.c_[x, y]).query(pts, k=1)
        val = np.where(d <= HEX_RADIO, a[j, 2], 0.0)
        s = np.bincount(dueño, weights=val, minlength=len(t))
        c = np.bincount(dueño, minlength=len(t))
        out[k] = s / np.maximum(c, 1)
    return out


def contar_en_radio(t, pts_lonlat, radio):
    from pyproj import Transformer
    from scipy.spatial import cKDTree
    if len(pts_lonlat) == 0:
        return np.zeros(len(t))
    a = np.array(pts_lonlat)
    x, y = Transformer.from_crs(4326, CRS_M, always_xy=True).transform(a[:, 0], a[:, 1])
    mid = t.geometry.interpolate(0.5, normalized=True)
    tree = cKDTree(np.c_[x, y])
    return np.array([len(v) for v in tree.query_ball_point(np.c_[mid.x, mid.y], radio)])


def indice_literatura(t, coef):
    z = lambda s: (s - s.mean()) / (s.std() or 1)
    ln_s = (math.log(coef["betw_z"]) * z(t["betw"]) + math.log(coef["locales_z"]) * z(t["locales"])
            + math.log(coef["paraderos"]) * t["paraderos"])
    return np.exp(ln_s - ln_s.mean())


def percentil(s):
    """Percentil dentro del Gran Santiago (0 = menos riesgoso, 1 = más).
    Los tramos sin eventos quedan en 0."""
    return s.rank(pct=True, method="max").where(s > 0, 0.0)


def indice_riesgo(G, siniestros, capas, locales, paraderos):
    import geopandas as gpd
    import networkx as nx
    t = tramos(G)
    log(f"Tramos físicos: {len(t)}")
    # Capa vial: siniestros de la jornada pegados al tramo más cercano
    j = gpd.sjoin_nearest(siniestros, t[["geometry"]], max_distance=SNAP, how="inner")
    j = j[~j.index.duplicated()]
    t["n_sin"] = np.bincount(j["index_right"], minlength=len(t))
    # Capa delictual: eventos STOP reales
    hx = capa_hex(t, capas, list(capas))
    t["del_vi"], t["del_fu"] = hx["EVE_ROB_VI"], hx["EVE_ROB_FU"]
    t["del_hurto"] = hx.get("EVE_HURTO", np.zeros(len(t)))
    t["delito"] = sum(hx[k] for k in CAPAS_DELITO)
    # Índice de literatura del avance (solo para validar)
    log("Betweenness (muestra) para el índice de literatura...")
    D = nx.DiGraph()
    for u, v, d in G.edges(data=True):
        if not D.has_edge(u, v) or d["length"] < D[u][v]["length"]:
            D.add_edge(u, v, length=d["length"])
    eb = nx.edge_betweenness_centrality(D, k=min(K_BETW, D.number_of_nodes()), weight="length", seed=SEMILLA)
    bt = {}
    for (u, v), b in eb.items():
        key = tuple(sorted((u, v))); bt[key] = bt.get(key, 0) + b
    t["betw"] = t["tramo"].map(bt).fillna(0)
    t["locales"] = contar_en_radio(t, locales, RADIO_POI)
    t["paraderos"] = contar_en_radio(t, paraderos, RADIO_POI)
    t["s_lit"] = indice_literatura(t, COEF_LIT)
    # Percentiles e índice
    t["P_vial"] = percentil(t["n_sin"].astype(float))
    t["P_del"] = percentil(t["delito"])
    t["P_lit"] = t["s_lit"].rank(pct=True, method="max")
    t["I"] = t[["P_vial", "P_del"]].max(axis=1)
    return t


# ----------------------------------------------------------------------------
# 3. Grafo compacto y modelo (Dijkstra con scipy)
# ----------------------------------------------------------------------------
class Red:
    """Grafo dirigido con un solo arco por par (u, v) (el más rápido)."""

    def __init__(self, G, t):
        pos = {tr: i for i, tr in enumerate(t["tramo"])}
        tcols = {c: t[c].to_numpy(dtype=float) for c in ["n_sin", "delito", "P_vial", "P_del", "I", "s_lit", "P_lit"]}
        nodos = list(G.nodes)
        self.idx = {n: i for i, n in enumerate(nodos)}
        self.osmid = np.array(nodos)
        self.x = np.array([G.nodes[n]["x"] for n in nodos])
        self.y = np.array([G.nodes[n]["y"] for n in nodos])
        mejor = {}
        for u, v, k, d in G.edges(keys=True, data=True):
            if u == v:
                continue
            if (u, v) not in mejor or d["travel_time"] < mejor[(u, v)][1]["travel_time"]:
                mejor[(u, v)] = (k, d)
        SEM = []
        U, V, T, L, geoms, cols = [], [], [], [], [], {c: [] for c in
                                                          ["n_sin", "delito", "P_vial", "P_del", "I", "s_lit", "P_lit"]}
        names = []
        for (u, v), (k, d) in mejor.items():
            ri = pos[tuple(sorted((u, v)))]
            U.append(self.idx[u]); V.append(self.idx[v])
            T.append(max(d["travel_time"], 0.05)); L.append(d["length"]); SEM.append(d.get("semaforo", 0))
            g = d.get("geometry")
            coords = list(g.coords) if g is not None else [(G.nodes[u]["x"], G.nodes[u]["y"]), (G.nodes[v]["x"], G.nodes[v]["y"])]
            geoms.append(coords)
            for c in cols:
                cols[c].append(tcols[c][ri])
            nm = d.get("name", "")
            names.append(nm[0] if isinstance(nm, list) else (nm if isinstance(nm, str) else ""))
        self.U, self.V = np.array(U), np.array(V)
        self.T, self.L = np.array(T), np.array(L)
        self.sem = np.array(SEM)
        for c, vals in cols.items():
            setattr(self, c, np.array(vals))
        self.geoms, self.names = geoms, names
        self.N, self.E = len(nodos), len(U)
        self.arco = {(a, b): i for i, (a, b) in enumerate(zip(U, V))}

    def cerca(self, n):
        """Nodos a menos de RADIO_ACCESO metros del nodo n."""
        dx = (self.x - self.x[n]) * 111320 * math.cos(math.radians(self.y[n]))
        dy = (self.y - self.y[n]) * 110540
        return dx * dx + dy * dy <= RADIO_ACCESO ** 2

    def ruta(self, o, z, q, suave=False):
        """Índices de arcos de la ruta de menor tiempo sin arcos críticos,
        salvo los que salen del entorno del origen o llegan al entorno del
        destino (RADIO_ACCESO). q = 0 -> ruta rápida."""
        from scipy.sparse import csr_matrix
        from scipy.sparse.csgraph import dijkstra
        if q > 0:
            cerca_o = self.cerca(o) | (np.arange(self.N) == o)
            cerca_z = self.cerca(z) | (np.arange(self.N) == z)
            mask = (self.I <= 1 - q) | cerca_o[self.U] | cerca_z[self.V]
        else:
            mask = np.ones(self.E, bool)
        if suave:
            # Respaldo cuando no hay ruta sin arcos críticos: cada arco crítico suma
            # PENALIDAD segundos al costo, de modo que se evita solo si el rodeo cuesta menos.
            M = csr_matrix((self.T + PENALIDAD * (~mask), (self.U, self.V)), shape=(self.N, self.N))
            mask = np.ones(self.E, bool)
        else:
            M = csr_matrix((self.T[mask], (self.U[mask], self.V[mask])), shape=(self.N, self.N))
        dist, pred = dijkstra(M, indices=o, return_predecessors=True)
        if not np.isfinite(dist[z]):
            return None
        camino, n = [], z
        while n != o:
            p = pred[n]; camino.append(self.arco[(p, n)]); n = p
        return camino[::-1]

    def medir(self, arcos, q=Q_BASE):
        a = np.array(arcos, dtype=int)
        return {"tiempo_s": self.T[a].sum(), "largo_m": self.L[a].sum(),
                "siniestros": self.n_sin[a].sum(),
                "exp_del": (self.delito[a] * self.L[a]).sum() / 1000,
                "criticos": int((self.I[a] > 1 - q).sum()),
                "criticos_1pct": int((self.I[a] > 1 - Q_BASE).sum()),
                "semaforos": int(self.sem[a].sum())}


def dist_m(r, a, b):
    dx = (r.x[a] - r.x[b]) * 111320 * math.cos(math.radians(r.y[a]))
    dy = (r.y[a] - r.y[b]) * 110540
    return math.hypot(dx, dy)


def pares_od(r, n):
    rng = np.random.default_rng(SEMILLA)
    out = []
    while len(out) < n:
        o, z = (int(v) for v in rng.choice(r.N, 2, replace=False))
        if DIST_MIN <= dist_m(r, o, z) <= DIST_MAX:
            out.append((o, z))
    return out


def evaluar(r):
    """Mismos pares para todos los q. Si no hay ruta sin tramos críticos, el
    repartidor recibe la de menos tramos críticos (columna factible = False)."""
    filas = []
    for i, (o, z) in enumerate(pares_od(r, N_PARES)):
        base = r.ruta(o, z, 0)
        if base is None:
            continue
        mb = r.medir(base)
        filas.append({"par": i, "q": 0.0, "factible": True, "cambia": False, **mb})
        for q in Q_SENS:
            c = r.ruta(o, z, q)
            fact = c is not None
            c = c if fact else r.ruta(o, z, q, suave=True)
            m = r.medir(c, q)
            filas.append({"par": i, "q": q, "factible": fact, "cambia": c != base, **m,
                          "criticos_rapida_q": r.medir(base, q)["criticos"]})
        if i % 50 == 0:
            log(f"  par {i}/{N_PARES}")
    return pd.DataFrame(filas)


def resumir(df):
    base = df[df.q == 0].set_index("par")
    filas = []
    for q in Q_SENS:
        d = df[df.q == q].set_index("par").loc[base.index]
        aum = 100 * (d["tiempo_s"] / base["tiempo_s"] - 1)
        filas.append({
            "q": q,
            "pct_factible": 100 * d["factible"].mean(),
            "pct_rapida_cruza": 100 * (d["criticos_rapida_q"] > 0).mean(),
            "pct_cambia": 100 * d["cambia"].mean(),
            "aum_tiempo_media_pct": aum.mean(),
            "aum_tiempo_mediana_pct": aum.median(),
            "aum_tiempo_p90_pct": aum.quantile(0.9),
            "aum_tiempo_s": (d["tiempo_s"] - base["tiempo_s"]).mean(),
            "red_siniestros_pct": 100 * (1 - d["siniestros"].sum() / max(base["siniestros"].sum(), 1e-9)),
            "red_exp_del_pct": 100 * (1 - d["exp_del"].sum() / max(base["exp_del"].sum(), 1e-9)),
            "red_criticos1_pct": 100 * (1 - d["criticos_1pct"].sum() / max(base["criticos_1pct"].sum(), 1e-9)),
        })
    return pd.DataFrame(filas)


def jornadas(r):
    """N_DIAS jornadas de N_PARADAS entregas dentro de una zona de RADIO_ZONA.
    El orden lo fija la 'empresa' (vecino más cercano, sin mirar el riesgo);
    cada tramo entre paradas se resuelve con cada q."""
    rng = np.random.default_rng(SEMILLA + 1)
    filas = []
    for dia in range(N_DIAS):
        c = int(rng.integers(r.N))
        cerca = [i for i in range(r.N) if dist_m(r, i, c) <= RADIO_ZONA]
        if len(cerca) < N_PARADAS:
            continue
        paradas = [int(v) for v in rng.choice(cerca, N_PARADAS, replace=False)]
        orden = [paradas.pop(0)]
        while paradas:
            k = min(range(len(paradas)), key=lambda i: dist_m(r, orden[-1], paradas[i]))
            orden.append(paradas.pop(k))
        tot = {q: {"tiempo_s": 0.0, "siniestros": 0.0, "exp_del": 0.0, "criticos_1pct": 0, "sin_alt": 0}
               for q in [0.0] + Q_SENS}
        tramos_ok = 0
        for o, z in zip(orden[:-1], orden[1:]):
            cr = r.ruta(o, z, 0)
            if cr is None:
                continue
            tramos_ok += 1
            for q in tot:
                cs = cr if q == 0 else r.ruta(o, z, q)
                if cs is None:
                    cs = r.ruta(o, z, q, suave=True); tot[q]["sin_alt"] += 1
                m = r.medir(cs)
                for v in ("tiempo_s", "siniestros", "exp_del", "criticos_1pct"):
                    tot[q][v] += m[v]
        for q, v in tot.items():
            filas.append({"dia": dia, "q": q, "tramos": tramos_ok, **v})
        log(f"  jornada {dia + 1}/{N_DIAS}")
    return pd.DataFrame(filas)


def resumir_jornadas(jor):
    b = jor[jor.q == 0].set_index("dia")
    filas = []
    for q in Q_SENS:
        d = jor[jor.q == q].set_index("dia").loc[b.index]
        filas.append({
            "q": q,
            "min_rapida": b["tiempo_s"].mean() / 60, "min_segura": d["tiempo_s"].mean() / 60,
            "min_extra": (d["tiempo_s"] - b["tiempo_s"]).mean() / 60,
            "pct_extra": 100 * (d["tiempo_s"].sum() / b["tiempo_s"].sum() - 1),
            "criticos_rapida": b["criticos_1pct"].mean(), "criticos_segura": d["criticos_1pct"].mean(),
            "red_siniestros_pct": 100 * (1 - d["siniestros"].sum() / b["siniestros"].sum()),
            "red_exp_del_pct": 100 * (1 - d["exp_del"].sum() / b["exp_del"].sum()),
            "pct_sin_alternativa": 100 * d["sin_alt"].sum() / max(d["tramos"].sum(), 1),
        })
    return pd.DataFrame(filas)


# ----------------------------------------------------------------------------
# 4. Validación de la capa delictual y concentración del riesgo
# ----------------------------------------------------------------------------
def validar(t):
    from scipy.stats import spearmanr
    filas = []
    rho = spearmanr(t["s_lit"], t["delito"]).correlation
    for q in Q_SENS:
        a = set(t.index[t["P_lit"] > 1 - q]); b = set(t.index[t["P_del"] > 1 - q])
        filas.append({"q": q, "criticos_lit": len(a), "criticos_stop": len(b),
                      "coinciden_pct": 100 * len(a & b) / max(len(b), 1), "spearman": rho})
    return pd.DataFrame(filas)


def concentracion(t):
    """Qué parte del riesgo concentra el x % de los tramos más riesgosos
    (ley de concentración del delito, Weisburd 2015)."""
    ev_del = t["delito"] * t["length"] / (2 * HEX_RADIO)   # eventos aprox. a lo largo del tramo
    filas = []
    for x in [0.005, 0.01, 0.02, 0.05, 0.10]:
        k = max(1, int(round(x * len(t))))
        filas.append({"pct_tramos": 100 * x,
                      "pct_siniestros": 100 * t["n_sin"].nlargest(k).sum() / t["n_sin"].sum(),
                      "pct_delitos": 100 * ev_del.loc[t["delito"].nlargest(k).index].sum() / ev_del.sum()})
    return pd.DataFrame(filas)


# ----------------------------------------------------------------------------
# 5. Salidas para el informe y la web
# ----------------------------------------------------------------------------
def fmt(x, dec=1):
    return f"{x:,.{dec}f}".replace(",", "X").replace(".", ",").replace("X", ".")


def escribir_tex(c):
    with open(os.path.join(OUT, "cifras_final.tex"), "w", encoding="utf-8") as f:
        for k, v in c.items():
            f.write(f"\\newcommand{{\\{k}}}{{{v}}}\n")


def tabla_tex(df, cols, nombre, encabezado, formatos):
    with open(os.path.join(OUT, nombre), "w", encoding="utf-8") as f:
        f.write("\\begin{tabular}{" + "r" * len(cols) + "}\n\\toprule\n" + encabezado + " \\\\\n\\midrule\n")
        for _, r in df.iterrows():
            f.write(" & ".join(fm(r[c]) for c, fm in zip(cols, formatos)) + " \\\\\n")
        f.write("\\bottomrule\n\\end{tabular}\n")


def exportar_web(r, t, capas, meta_stop, res, resj, demo=False):
    """grafo.bin (little endian):
       magic 'DSV1', N, E (uint32)
       lon, lat de nodos (float32 x N, x2)
       off (uint32 x N+1): arcos ordenados por origen (CSR)
       dst (uint32 x E), t (uint16 decisegundos x E), pv, pd (uint16 percentil*65535 x E),
       sin (uint16 x E), del (uint16 eventos*10 x E), len (uint16 m x E)
       ng (uint8 x E): puntos intermedios de cada arco; luego lon/lat float32 de esos puntos."""
    os.makedirs(WEB, exist_ok=True)
    orden = np.lexsort((r.V, r.U))
    U, V = r.U[orden], r.V[orden]
    off = np.zeros(r.N + 1, np.uint32)
    np.add.at(off, U + 1, 1)
    off = np.cumsum(off).astype(np.uint32)
    q16 = lambda a: np.clip(np.round(a * 65535), 0, 65535).astype(np.uint16)
    inter, ng = [], np.zeros(r.E, np.uint8)
    for k, i in enumerate(orden):
        mid = r.geoms[i][1:-1]
        if len(mid) > 255:
            mid = mid[:: int(math.ceil(len(mid) / 255))][:255]
        ng[k] = len(mid); inter.extend(mid)
    inter = np.array(inter, np.float32).reshape(-1, 2) if inter else np.zeros((0, 2), np.float32)
    with open(os.path.join(WEB, "grafo.bin"), "wb") as f:
        f.write(b"DSV1"); f.write(struct.pack("<II", r.N, r.E))
        f.write(r.x.astype("<f4").tobytes()); f.write(r.y.astype("<f4").tobytes())
        f.write(off.astype("<u4").tobytes()); f.write(V.astype("<u4").tobytes())
        f.write(np.clip(np.round(r.T[orden] * 10), 1, 65535).astype("<u2").tobytes())
        f.write(q16(r.P_vial[orden]).astype("<u2").tobytes()); f.write(q16(r.P_del[orden]).astype("<u2").tobytes())
        f.write(np.clip(r.n_sin[orden], 0, 65535).astype("<u2").tobytes())
        f.write(np.clip(np.round(r.delito[orden] * 10), 0, 65535).astype("<u2").tobytes())
        f.write(np.clip(np.round(r.L[orden]), 0, 65535).astype("<u2").tobytes())
        f.write(ng.tobytes()); f.write(inter.astype("<f4").tobytes())
    # Identificador OSM de cada nodo (float64, exacto hasta 2^53), en el mismo orden que grafo.bin:
    # permite recorrer con este modelo la ruta de un navegador externo (OSRM).
    with open(os.path.join(WEB, "nodos.bin"), "wb") as f:
        f.write(b"NOD1"); f.write(struct.pack("<I", r.N))
        f.write(np.asarray(r.osmid, dtype="<f8").tobytes())
    # Hexágonos para el mapa de calor: lon, lat (float32), vi, fu, hurto (uint16)
    claves = {}
    for j, k in enumerate(["EVE_ROB_VI", "EVE_ROB_FU", "EVE_HURTO"]):
        for lon, lat, c in capas.get(k, []):
            claves.setdefault((round(lon, 5), round(lat, 5)), [0, 0, 0])[j] = int(c)
    hx = np.array([[lo, la, *v] for (lo, la), v in claves.items()], dtype=np.float64)
    with open(os.path.join(WEB, "hex.bin"), "wb") as f:
        f.write(b"HEX1"); f.write(struct.pack("<I", len(hx)))
        f.write(hx[:, 0].astype("<f4").tobytes()); f.write(hx[:, 1].astype("<f4").tobytes())
        f.write(np.clip(hx[:, 2:], 0, 65535).astype("<u2").T.copy().tobytes())
    meta = {
        "nombre": "Desvío", "demo": demo, "bbox": BBOX, "nodos": int(r.N), "arcos": int(r.E), "tramos": int(len(t)),
        "q_base": Q_BASE, "q_opciones": Q_SENS, "radio_acceso": RADIO_ACCESO,
        "tiempo": {"factor_vel": FACTOR_VEL, "demora_semaforo_s": round(DEMORA_SEMAFORO, 1),
                   "congestion_punta": CONGESTION_PUNTA},
        "stop": {"desde": meta_stop["desde"], "hasta": meta_stop["hasta"], "capas": CAPAS_DELITO},
        "conaset": {"periodo": "2020-2025", "jornada": [HORA_INI, HORA_FIN]},
        "sensibilidad": res.round(2).to_dict(orient="records"),
        "jornada": resj.round(2).to_dict(orient="records"),
        "generado": time.strftime("%Y-%m-%d %H:%M"),
    }
    with open(os.path.join(WEB, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    log(f"Web: grafo.bin {os.path.getsize(os.path.join(WEB, 'grafo.bin')) / 1e6:.1f} MB, "
        f"hex.bin {os.path.getsize(os.path.join(WEB, 'hex.bin')) / 1e6:.1f} MB")


def figuras(r, t, res, ejemplo):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    tt = t.to_crs(4326)
    crit = tt["I"] > 1 - Q_BASE
    fig, ax = plt.subplots(figsize=(7.5, 7.5))
    tt[~crit].plot(ax=ax, color="#c9ccc8", linewidth=0.25)
    tt[crit & (tt.P_vial > 1 - Q_BASE)].plot(ax=ax, color="#d98e04", linewidth=1.4, label="Crítico por siniestros")
    tt[crit & (tt.P_del > 1 - Q_BASE)].plot(ax=ax, color="#b3261e", linewidth=1.4, label="Crítico por delitos (STOP)")
    ax.set_axis_off(); ax.legend(loc="lower left", frameon=False)
    fig.savefig(os.path.join(OUT, "mapa_criticos.png"), dpi=220, bbox_inches="tight"); plt.close(fig)

    etiquetas = [fmt(100 * x) + " %" for x in res["q"]]
    xs = np.arange(len(res))
    fig, (a1, a2) = plt.subplots(1, 2, figsize=(7.6, 3.2))
    a1.bar(xs - 0.18, res["aum_tiempo_mediana_pct"], 0.36, color="#5b6166", label="Mediana")
    a1.bar(xs + 0.18, res["aum_tiempo_media_pct"], 0.36, color="#b9bdbf", label="Promedio")
    a1.set_title("Costo: aumento del tiempo (%)", fontsize=10, loc="left")
    a2.plot(xs, res["red_siniestros_pct"], "o-", color="#d98e04", label="Siniestros")
    a2.plot(xs, res["red_criticos1_pct"], "^-", color="#0f6e46", label="Tramos críticos (1 %)")
    a2.plot(xs, res["red_exp_del_pct"], "s-", color="#b3261e", label="Exposición a robos")
    a2.axhline(0, color="#888", linewidth=0.6)
    a2.set_title("Beneficio: reducción (%)", fontsize=10, loc="left")
    for ax in (a1, a2):
        ax.set_xticks(xs, [f"{e}\n({fmt(f, 0)} %)" for e, f in zip(etiquetas, res["pct_factible"])], fontsize=8)
        ax.spines[["top", "right"]].set_visible(False)
        ax.tick_params(labelsize=8)
    a1.legend(frameon=False, fontsize=7, loc="upper left")
    lo, hi = a2.get_ylim()
    a2.set_ylim(lo, hi + 0.35 * (hi - lo))  # espacio sobre las curvas para la leyenda
    a2.legend(frameon=False, fontsize=7, loc="upper left", ncol=2)
    fig.text(0.01, -0.03, "Eje horizontal: q y, entre paréntesis, porcentaje de pares con ruta sin tramos críticos.", fontsize=7, color="#5b6166")
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, "curva_q.png"), dpi=220, bbox_inches="tight"); plt.close(fig)

    if ejemplo:
        fig, ax = plt.subplots(figsize=(6.5, 6.5))
        todos = [a for c in ejemplo["rutas"].values() for a in c]
        xs = [p[0] for a in todos for p in r.geoms[a]]; ys = [p[1] for a in todos for p in r.geoms[a]]
        pad = 0.004
        sel = tt.cx[min(xs) - pad:max(xs) + pad, min(ys) - pad:max(ys) + pad]
        sel.plot(ax=ax, color="#dcdfdb", linewidth=0.5)
        sel[sel["I"] > 1 - Q_BASE].plot(ax=ax, color="#e9a9a3", linewidth=1.6)
        estilos = {0.0: ("#5b6166", 6, "Ruta rápida"), 0.01: ("#0f7a4d", 3.5, "q = 1 %"), 0.05: ("#2a5db0", 2, "q = 5 %")}
        for q, arcos in ejemplo["rutas"].items():
            col, w, lab = estilos.get(q, ("#000", 1, f"q={q}"))
            for n, a in enumerate(arcos):
                g = np.array(r.geoms[a]); ax.plot(g[:, 0], g[:, 1], color=col, linewidth=w, label=lab if n == 0 else None,
                                                  solid_capstyle="round")
        o, z = ejemplo["o"], ejemplo["z"]
        ax.plot(r.x[o], r.y[o], "o", color="black", markersize=9); ax.plot(r.x[z], r.y[z], "s", color="black", markersize=9)
        ax.set_xlim(min(xs) - pad, max(xs) + pad); ax.set_ylim(min(ys) - pad, max(ys) + pad)
        ax.set_axis_off()
        fig.legend(*ax.get_legend_handles_labels(), loc="lower center", ncol=3, frameon=False, bbox_to_anchor=(0.5, -0.02))
        fig.savefig(os.path.join(OUT, "mapa_ejemplo_q.png"), dpi=220, bbox_inches="tight"); plt.close(fig)


def elegir_ejemplo(r, df):
    """Par en que q = 1 % cambia la ruta con aumento de tiempo cercano a la mediana."""
    b = df[df.q == 0].set_index("par")["tiempo_s"]
    d = df[(df.q == Q_BASE) & df.factible & df.cambia].copy()
    if d.empty:
        return None
    d["aum"] = d["tiempo_s"].values / b.loc[d["par"]].values - 1
    par = int(d.iloc[(d["aum"] - d["aum"].median()).abs().argsort().iloc[0]]["par"])
    o, z = pares_od(r, N_PARES)[par]
    rutas = {0.0: r.ruta(o, z, 0)}
    for q in (Q_BASE, 0.05):
        c = r.ruta(o, z, q)
        if c is not None:
            rutas[q] = c
    return {"par": par, "o": o, "z": z, "rutas": rutas, "medidas": {q: r.medir(c) for q, c in rutas.items()}}


# ----------------------------------------------------------------------------
# Modo demo: grilla sintética con los hexágonos STOP reales
# ----------------------------------------------------------------------------
def demo_grafo():
    import networkx as nx
    from shapely.geometry import LineString
    rng = np.random.default_rng(1)
    n, paso = 40, 120
    lon0, lat0 = -70.69, -33.475
    G = nx.MultiDiGraph(crs="epsg:4326")
    for i in range(n):
        for j in range(n):
            G.add_node(i * n + j, x=lon0 + j * paso / 92900, y=lat0 + i * paso / 110540)
    for i in range(n):
        for j in range(n):
            for di, dj in [(0, 1), (1, 0)]:
                if i + di < n and j + dj < n:
                    a, b = i * n + j, (i + di) * n + j + dj
                    vel = 50 if (i % 6 == 0 or j % 6 == 0) else 30
                    for u, v in [(a, b), (b, a)]:
                        geom = LineString([(G.nodes[u]["x"], G.nodes[u]["y"]), (G.nodes[v]["x"], G.nodes[v]["y"])])
                        G.add_edge(u, v, length=paso, speed_kph=vel, travel_time=paso / (vel / 3.6), geometry=geom,
                                   name=f"Calle {i}" if di == 0 else f"Avenida {j}")
    cx, cy = lon0 + n * paso / 92900 / 2, lat0 + n * paso / 110540 / 2
    loc = list(zip(rng.normal(cx, 0.006, 800), rng.normal(cy, 0.006, 800)))
    par = list(zip(rng.normal(cx, 0.01, 150), rng.normal(cy, 0.01, 150)))
    return G, loc, par


def demo_siniestros():
    import geopandas as gpd
    rng = np.random.default_rng(2)
    k = 3000
    df = pd.DataFrame({"lon": rng.normal(-70.66, 0.012, k), "lat": rng.normal(-33.45, 0.01, k),
                       "hora": rng.integers(0, 24, k)})
    total = len(df)
    df = df[(df.hora >= HORA_INI) & (df.hora < HORA_FIN)]
    return gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.lon, df.lat), crs=4326).to_crs(CRS_M), total


# ----------------------------------------------------------------------------
def main():
    global N_PARES, N_DIAS, K_BETW
    ap = argparse.ArgumentParser()
    ap.add_argument("--demo", action="store_true", help="grilla sintética para probar el código")
    a = ap.parse_args()
    for d in (CACHE, OUT, WEB):
        os.makedirs(d, exist_ok=True)
    t0 = time.time()
    meta_stop, capas = cargar_stop()
    if a.demo:
        N_PARES, N_DIAS, K_BETW = 40, 4, 100
        G, locales, paraderos = demo_grafo()
        sin, sin_total = demo_siniestros()
    else:
        G, locales, paraderos = cargar_grafo()
        sin, sin_total = cargar_siniestros()
    log(f"Grafo: {G.number_of_nodes()} nodos, {G.number_of_edges()} arcos")
    if a.demo:
        n_sem, sem = 0, pd.DataFrame(columns=["lon", "lat"])
        for _, _, d in G.edges(data=True):
            d["travel_time"] = d["length"] / (FACTOR_VEL * d["speed_kph"] / 3.6)
    else:
        sem = cargar_semaforos()
        n_sem = marcar_semaforos(G, sem)
    tpk = os.path.join(CACHE, "tramos.pkl")
    tcsv = os.path.join(OUT, "tramos_riesgo.csv")
    if os.path.exists(tpk) and not a.demo:
        log("Usando tramos con riesgo ya calculados (cache/tramos.pkl)")
        t = pd.read_pickle(tpk)
    elif os.path.exists(tcsv) and not a.demo:
        import ast
        log("Reutilizando resultados/tramos_riesgo.csv (riesgo ya calculado)")
        prev = pd.read_csv(tcsv)
        prev["tramo"] = prev["tramo"].map(lambda s: tuple(ast.literal_eval(s)))
        t = tramos(G)[["tramo", "geometry"]].merge(prev, on="tramo", how="left")
        t.to_pickle(tpk)
    else:
        t = indice_riesgo(G, sin, capas, locales, paraderos)
        if not a.demo:
            t.to_pickle(tpk)
    t.drop(columns="geometry").to_csv(os.path.join(OUT, "tramos_riesgo.csv"), index=False)
    r = Red(G, t)
    log("Evaluando pares origen-destino (mismos pares para todos los q)...")
    df = evaluar(r)
    df.to_csv(os.path.join(OUT, "pares.csv"), index=False)
    res = resumir(df)
    res.to_csv(os.path.join(OUT, "sensibilidad.csv"), index=False)
    print(res.round(1).to_string(index=False))
    log("Simulando jornadas de reparto...")
    jor = jornadas(r)
    jor.to_csv(os.path.join(OUT, "jornadas.csv"), index=False)
    resj = resumir_jornadas(jor)
    resj.to_csv(os.path.join(OUT, "jornadas_resumen.csv"), index=False)
    print(resj.round(1).to_string(index=False))
    val = validar(t); val.to_csv(os.path.join(OUT, "validacion_capa_delictual.csv"), index=False)
    con = concentracion(t); con.to_csv(os.path.join(OUT, "concentracion.csv"), index=False)
    print(val.round(2).to_string(index=False)); print(con.round(1).to_string(index=False))
    ej = elegir_ejemplo(r, df)

    # Tablas LaTeX
    p = lambda x: fmt(100 * x) + "\\,\\%"
    pc = lambda x: fmt(x) + "\\,\\%"
    tabla_tex(res, ["q", "pct_factible", "pct_cambia", "aum_tiempo_media_pct", "aum_tiempo_mediana_pct",
                    "red_siniestros_pct", "red_exp_del_pct"], "tabla_sensibilidad.tex",
              "$q$ & Con solución & Cambia la ruta & Aumento medio & Aumento mediano & Menos siniestros & Menos exp. delictual",
              [p, pc, pc, pc, pc, pc, pc])
    tabla_tex(resj, ["q", "min_extra", "pct_extra", "criticos_rapida", "criticos_segura", "red_siniestros_pct",
                     "red_exp_del_pct"], "tabla_jornada.tex",
              "$q$ & Min. extra & Tiempo extra & Críticos (rápida) & Críticos (segura) & Menos siniestros & Menos exp. delictual",
              [p, lambda x: fmt(x), pc, lambda x: fmt(x), lambda x: fmt(x), pc, pc])
    tabla_tex(val, ["q", "criticos_lit", "criticos_stop", "coinciden_pct"], "tabla_validacion.tex",
              "$q$ & Críticos (literatura) & Críticos (STOP) & Coinciden", [p, lambda x: fmt(x, 0), lambda x: fmt(x, 0), pc])
    tabla_tex(con, ["pct_tramos", "pct_siniestros", "pct_delitos"], "tabla_concentracion.tex",
              "Tramos más riesgosos & Siniestros & Delitos", [pc, pc, pc])

    fila = res[res.q == Q_BASE].iloc[0]; fj = resj[resj.q == Q_BASE].iloc[0]
    crit = t["I"] > 1 - Q_BASE
    c = {
        "fNodos": fmt(r.N, 0), "fArcos": fmt(r.E, 0), "fTramos": fmt(len(t), 0),
        "fKmRed": fmt(t["length"].sum() / 1000, 0), "fCriticos": fmt(int(crit.sum()), 0),
        "fPctCriticos": fmt(100 * crit.mean()), "fKmCriticos": fmt(t.loc[crit, "length"].sum() / 1000),
        "fSinTotal": fmt(sin_total, 0), "fSinJornada": fmt(len(sin), 0), "fSinRed": fmt(int(t["n_sin"].sum()), 0),
        "fStopVI": fmt(int(capas["EVE_ROB_VI"][:, 2].sum()), 0), "fStopFU": fmt(int(capas["EVE_ROB_FU"][:, 2].sum()), 0),
        "fStopDesde": meta_stop["desde"][:10], "fStopHasta": meta_stop["hasta"][:10],
        "fPares": fmt(df[df.q == 0]["par"].nunique(), 0),
        "fFactible": fmt(fila.pct_factible), "fCruza": fmt(fila.pct_rapida_cruza), "fCambia": fmt(fila.pct_cambia),
        "fAumMedia": fmt(fila.aum_tiempo_media_pct), "fAumMediana": fmt(fila.aum_tiempo_mediana_pct),
        "fAumSeg": fmt(fila.aum_tiempo_s, 0), "fRedSin": fmt(fila.red_siniestros_pct), "fRedDel": fmt(fila.red_exp_del_pct),
        "fJorDias": fmt(jor["dia"].nunique(), 0), "fJorMinR": fmt(fj.min_rapida), "fJorMinS": fmt(fj.min_segura),
        "fJorMinExtra": fmt(fj.min_extra), "fJorPctExtra": fmt(fj.pct_extra), "fJorCritR": fmt(fj.criticos_rapida),
        "fJorCritS": fmt(fj.criticos_segura), "fJorRedSin": fmt(fj.red_siniestros_pct), "fJorRedDel": fmt(fj.red_exp_del_pct),
        "fJorSinAlt": fmt(fj.pct_sin_alternativa),
        "fSpearman": fmt(val["spearman"].iloc[0], 2),
        "fCoincide": fmt(val.loc[val.q == Q_BASE, "coinciden_pct"].iloc[0]),
        "fConcSin": fmt(con.loc[con.pct_tramos == 1.0, "pct_siniestros"].iloc[0]),
        "fConcDel": fmt(con.loc[con.pct_tramos == 1.0, "pct_delitos"].iloc[0]),
        "fSemaforos": fmt(len(sem), 0), "fArcosSem": fmt(n_sem, 0),
        "fDemoraSem": fmt(DEMORA_SEMAFORO), "fFactorVel": fmt(100 * FACTOR_VEL, 0),
        "fVelMedia": fmt((df[df.q == 0]["largo_m"].sum() / 1000) / (df[df.q == 0]["tiempo_s"].sum() / 3600)),
        "fJorMinRPunta": fmt(fj.min_rapida * CONGESTION_PUNTA), "fJorMinExtraPunta": fmt(fj.min_extra * CONGESTION_PUNTA),
    }
    if ej:
        for q, nom in [(0.0, "R"), (Q_BASE, "S"), (0.05, "C")]:
            if q in ej["medidas"]:
                m = ej["medidas"][q]
                c.update({f"fEj{nom}Min": fmt(m["tiempo_s"] / 60), f"fEj{nom}Km": fmt(m["largo_m"] / 1000, 2),
                          f"fEj{nom}Crit": fmt(m["criticos_1pct"], 0), f"fEj{nom}Sin": fmt(m["siniestros"], 0),
                          f"fEj{nom}Del": fmt(m["exp_del"])})
        nm = lambda a: r.names[a] or "calle sin nombre"
        c["fEjDesde"], c["fEjHasta"] = nm(ej["rutas"][0.0][0]), nm(ej["rutas"][0.0][-1])
    escribir_tex(c)
    figuras(r, t, res, ej)
    exportar_web(r, t, capas, meta_stop, res, resj, demo=a.demo)
    log(f"Listo en {time.time() - t0:.0f} s. Resultados en ./{OUT}/ y ./{WEB}/")


if __name__ == "__main__":
    main()
