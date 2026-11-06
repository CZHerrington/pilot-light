import Link from "next/link";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import { DeviceSync } from "./sync.tsx";
import { Toaster } from "./toast.tsx";
import "./globals.css";

// self-hosted at build time, no runtime request to google
const sans = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-sans" });
const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-mono" });

export const metadata = { title: "Office board" };
export const viewport = { themeColor: "#0e0e0f", colorScheme: "dark" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body>
        <header>
          <h1>Office board</h1>
          <nav>
            <Link href="/">Board</Link>
            <Link href="/people">People</Link>
          </nav>
          <DeviceSync />
        </header>
        <main>{children}</main>
        <Toaster />
      </body>
    </html>
  );
}
