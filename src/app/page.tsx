import { SolvingWorkspace } from "@/features/solving/solving-workspace";

export default function Home() {
  return <>
    <a className="skip-link" href="#workspace">Skip to workspace</a>
    <SolvingWorkspace />
  </>;
}
