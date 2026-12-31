import { Analytics } from "@/features/analytics/analytics";

export const metadata = { title: "Solve analytics | Cuber Vision" };

export default function AnalyticsPage() {
  return <>
    <a className="skip-link" href="#analytics">Skip to analytics</a>
    <Analytics />
  </>;
}
