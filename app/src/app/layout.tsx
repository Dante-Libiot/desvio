import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Desvío · Rutas seguras para repartidores en Santiago",
  description:
    "La ruta más rápida entre tus entregas sin pasar por las cuadras con más siniestros o delitos del Gran Santiago. Tú eliges cuánta protección quieres.",
  icons: { icon: "/icon.svg" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0f6e46" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es-CL">
      <body>{children}</body>
    </html>
  );
}
