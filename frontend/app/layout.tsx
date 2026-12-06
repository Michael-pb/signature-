import type { Metadata, Viewport } from "next";

import { Footer } from "./components/footer";
import { Header } from "./components/header";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "SIGNATURE — Inactivity Contingency Vault",
  description:
    "Inactivity-based contingency vault on X Layer Testnet. A missed check-in is not proof of death.",
  icons: {
    icon: "/logo.svg",
    shortcut: "/logo.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0B0F12",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          {children}
          <Footer />
        </Providers>
      </body>
    </html>
  );
}
