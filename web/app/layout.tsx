import Link from "next/link";
import "./globals.css";

export const metadata = { title: "Office board" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <h1>Office board</h1>
          <nav>
            <Link href="/">Board</Link>
            <Link href="/people">People</Link>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
