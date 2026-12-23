import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Providers } from "./providers.js";
import "../styles.css";

export const metadata: Metadata = { title: "Curate AI — Research hub" };
export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover" };

// Applies a stored theme before first paint.
const THEME = `try{var t=localStorage.getItem("curate-theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME }} /></head>
      <body><Providers>{children}</Providers></body>
    </html>
  );
}
