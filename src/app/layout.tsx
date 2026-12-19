import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cuber Vision | Solving workspace",
  description: "Speedcubing practice with local camera timing, keyboard timing, scrambles and session statistics.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#workspace">
          Skip to workspace
        </a>
        {children}
      </body>
    </html>
  );
}
