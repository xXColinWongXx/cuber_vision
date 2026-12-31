import { IdentityProvider } from "@/features/account/use-identity";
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
        <IdentityProvider>{children}</IdentityProvider>
      </body>
    </html>
  );
}
