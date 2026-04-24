import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "宫格图片提取器 Pro",
  description: "自动识别宫格图片并支持自由微调单个切片位置",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className="h-full antialiased">
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
