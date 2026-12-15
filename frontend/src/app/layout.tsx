import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "DOST-GPT — Official DOST-SEI Scholarship Assistant",
  description:
    "Grounded hybrid-RAG assistant for DOST-SEI Undergraduate, JLSS, ASTHRDP, ERDT, CBPSME, STRAND, BEST for IP, and Foreign Graduate Scholarships.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
