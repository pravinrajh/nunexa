import type { Metadata } from "next";
import { Public_Sans, Barlow } from "next/font/google";
import { AuthProvider } from "@/frontend/auth-provider";
import "./globals.css";

/** ITAssetManagement_2026 Minimal UI fonts */
const publicSans = Public_Sans({
  variable: "--font-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const barlow = Barlow({
  variable: "--font-display",
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "Nunexa",
  description:
    "Drop an invoice, receipt, purchase order, or KYC page. Nunexa returns the fields you keep. Businesses store a schema and call the API.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className={`${publicSans.variable} ${barlow.variable} antialiased`}>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
