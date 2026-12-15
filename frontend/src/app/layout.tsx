import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Raleway } from "next/font/google";
import "./globals.css";

const raleway = Raleway({
  subsets: ["latin"],
  variable: "--font-sans",
  display: "swap",
  weight: ["400", "500", "600", "700"],
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Aiko",
  description:
    "Aiko — your clean, grounded assistant for official DOST-SEI scholarships, stipends, deadlines, and guidelines.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
  themeColor: "#FBFCFD",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${raleway.variable} ${jetbrainsMono.variable}`}
    >
      <body className="font-sans antialiased bg-[#FBFCFD] text-neutral-950">
        {children}
      </body>
    </html>
  );
}
