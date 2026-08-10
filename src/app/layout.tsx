import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { themeCssText } from "@/lib/color-values";

export const metadata: Metadata = {
  title: "Kerala Route Hazard Check — Idukki & Kottayam",
  description:
    "Check road conditions before you travel. Currently covers Idukki and Kottayam districts, Kerala.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <head>
        {/* Colour tokens generated from src/lib/color-values.ts — server
            rendered into the initial HTML, so there's no unstyled flash. */}
        <style dangerouslySetInnerHTML={{ __html: themeCssText() }} />
      </head>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
