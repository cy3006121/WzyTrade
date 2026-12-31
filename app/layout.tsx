import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./desk-ux.css";
import "./stock-analysis.css";
import "./flows.css";
import "./term-plans.css";
import "./alerts.css";
import "./showcase.css";
import "./insights.css";

export const metadata: Metadata = {
  title: "WzyTrade｜美股策略研究與模擬投組",
  description: "互動式量化研究作品。查詢 617 檔美股，檢視每日掃描統計、歷史回測和模擬投組。",
  applicationName: "WzyTrade",
  other: { "apple-mobile-web-app-capable": "yes" },
  appleWebApp: { capable: true, title: "WzyTrade", statusBarStyle: "black" },
  icons: {
    icon: "./alpha-icon.svg",
    apple: { url: "./apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  },
};
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0b1018",
  colorScheme: "dark",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-Hant-TW">
      <head>
        <link rel="manifest" href="./manifest.webmanifest" />
      </head>
      <body>{children}</body>
    </html>
  );
}
