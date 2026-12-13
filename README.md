# Desvío

Ruta de mínimo tiempo para repartidores de última milla en el Gran Santiago, sin pasar por las cuadras con más siniestros (CONASET) o más robos (STOP Carabineros). El usuario elige el nivel de protección `q`.

Proyecto semestral de Grafos y Algoritmos, Universidad Diego Portales, 2026.
Autores: Dante Libiot, Matías Vásquez, Luciano Bosio y Agustín Zúñiga.

```
desvio/
├── pipeline/   Python: arma la red, calcula el riesgo, evalúa el modelo y exporta datos
└── app/        Next.js: la app web (Dijkstra en el navegador) + Supabase
```

## 1. Correr el pipeline (en tu PC, una vez)

Requiere Python 3.10+ e internet. La primera corrida descarga el extracto OSM de Santiago desde BBBike (39 MB) y los siniestros de CONASET, y puede tardar entre 20 y 40 minutos (la betweenness del índice de literatura es la parte lenta).

```bash
cd pipeline
pip install -r requirements.txt
python pipeline_gran_santiago.py
```

- `resultados/`: tablas `.tex`/`.csv` y figuras para el informe (`cifras_final.tex`, `tabla_sensibilidad.tex`, `tabla_jornada.tex`, `tabla_validacion.tex`, `tabla_concentracion.tex`, `mapa_criticos.png`, `curva_q.png`, `mapa_ejemplo_q.png`).
- `web/`: `grafo.bin`, `hex.bin` y `meta.json`. **Cópialos a `app/public/data/`**.

Si la descarga de BBBike falla, baja a mano el archivo *Protocol Buffer (PBF)* desde https://download.bbbike.org/osm/bbbike/Santiago/ y déjalo en `pipeline/cache/Santiago.osm.pbf`.

Los hexágonos STOP ya están en `pipeline/datos/stop_hex_gran_santiago.json` (descargados el 12-12-2026).

Para probar el código sin descargar nada: `python pipeline_gran_santiago.py --demo`.

## 2. Crear el proyecto de Supabase (5 minutos)

1. Entra a https://supabase.com, crea una cuenta y un proyecto nuevo (región *South America (São Paulo)*).
2. En **SQL Editor > New query**, pega todo el contenido de `app/supabase/schema.sql` y presiona **Run**.
3. En **Authentication > URL Configuration**, pon en *Site URL* la dirección que te dé Vercel (paso 3), por ejemplo `https://desvio.vercel.app`, y agrégala también en *Redirect URLs*. Para probar en tu PC agrega `http://localhost:3000`.
4. En **Project Settings > API** copia la *Project URL* y la clave *anon public*.

El correo de inicio de sesión (enlace mágico) funciona de inmediato con el servidor de correo de Supabase, que tiene un límite de pocos correos por hora. Para la demo alcanza.

## 3. Publicar en Vercel

1. Sube la carpeta `desvio/` a un repositorio de GitHub.
2. Entra a https://vercel.com con tu cuenta de GitHub y elige **Add New > Project**, importa el repositorio y en **Root Directory** elige `app`.
3. En **Environment Variables** agrega:
   - `NEXT_PUBLIC_SUPABASE_URL` = la Project URL
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = la clave anon public
4. Presiona **Deploy**.

Sin las variables de Supabase la app igual funciona, como invitado (sin cuentas).

## 4. Desarrollo local

```bash
cd app
npm install
cp .env.example .env.local   # y completa las dos variables
npm run dev                  # http://localhost:3000
```

## Cómo funciona

- **Modelo:** mínimo tiempo con conservación de flujo; los arcos críticos (`max(P_vial, P_delito) > 1 − q`) se eliminan, salvo el primero y el último (la dirección de entrega no se puede cambiar). Se resuelve con Dijkstra.
- **Riesgo vial:** siniestros CONASET 2020–2025 entre 8:00 y 21:00, pegados al tramo más cercano (≤ 25 m).
- **Riesgo delictual:** robos con violencia + robos con fuerza de STOP Carabineros (12 meses), promedio de los hexágonos de 150 m que atraviesa cada tramo.
- **En el navegador:** `grafo.bin` (CSR) se carga en un Web Worker que corre Dijkstra con un montículo binario; cada cálculo toma milisegundos.
- **Datos de terceros:** mapa base © OpenStreetMap / CARTO; búsqueda de direcciones con Photon (komoot), sobre OpenStreetMap.
