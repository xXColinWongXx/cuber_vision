import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "cuber_vision | Solving workspace",
  description: "A focused workspace for 3×3 speedcubing practice. Timing and camera integration are in development.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#workspace">
          Skip to workspace
        </a>
        <header className="app-header">
          <div className="app-header-inner">
            <span className="wordmark">cuber<span>_</span>vision</span>
            <nav aria-label="Main navigation">
              <Link href="/" aria-current="page" className="nav-link">
                Workspace
              </Link>
            </nav>
          </div>
        </header>
        {children}
      </body>
    </html>
  );
}
