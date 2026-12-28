import { captureLimits } from "../calibration/flat-reference";
import { confirmedReading, maxAge } from "../timer/engine";
import { sensors, type Sensor } from "../calibration/geometry";
import { Icon } from "../solving/icon";
import { sensorIssue, placementIssue } from "../vision/placement";
import type { Snapshot } from "../vision/use-contact";
import styles from "./camera-preview.module.css";

export function feedback(contact: Snapshot | null, key: Sensor, threshold?: number) {
  if (!contact) return "Waiting";
  const item = contact.reading[key];
  if (item.reason === "Invalid hand geometry") return "Show full hand";
  if (!item.fresh || item.observedAtMs === null || item.observedAtMs > contact.now || contact.now - item.observedAtMs > maxAge) return "Tracking paused";
  const issue = sensorIssue(item, item.observedAtMs, threshold);
  if (issue === "invalid 3D hand or handedness") return "Tracking uncertain";
  if (/No visible hand/.test(issue)) return "Hand not visible";
  if (/outside|area|No palm/.test(issue)) return "Move inside sensor";
  if (issue === "reference geometry unavailable") return "Check hand tracking";
  if (issue === "palm facing up") return "Turn palm down";
  if (/uncertain/.test(issue)) return "Finger position unclear";
  if (/finger depth/.test(issue)) return "Match resting pose";
  if (/curled/.test(issue)) return "Relax fingers";
  if (/edge-on|tilted/.test(issue)) return "Flatten palm";
  if (/differs/.test(issue)) return "Check hand position";
  if (/ambiguous/i.test(issue)) return item.placement && !contact.reading[key === "left" ? "right" : "left"].placement?.inside ? "Waiting for other hand" : "Separate hands";
  if (item.mode === "precision" && (contact.capturing || threshold) && !item.restMatch) return "Match resting pose";
  if (contact.capturing && issue === "Capture flat hands") {
    const moving = item.motion ? item.motion.peak > item.motion.tolerance : (item.feature?.step ?? 0) > captureLimits.step;
    return item.feature?.reacquired || moving || contact.reason.includes("your " + key + " palm") ? "Hold still" : "Hand recognized";
  }
  if (issue === "Capture flat hands") return "Needs reference";
  if (issue) return "Show full hand";
  if (placementIssue(contact.reading, item.observedAtMs, contact.now, threshold) === "Distinct hands required") return "Separate hands";
  if (threshold || (confirmedReading(item, item.observedAtMs) && (item.stable === "active" || item.stable === "contact"))) return "Ready";
  if (item.issue) return "Recalibrate";
  if (item.stable === "released" || item.reason.includes("mismatch")) return "Rest palm flat";
  return "Hold still";
}

export function HandStatus({ messages }: { messages: Record<Sensor, string> }) {
  return <div className={styles.hands}>{sensors.map(key => {
    const text = messages[key];
    const ready = text === "Ready" || text === "Fits" || text === "Hand recognized";
    return <div key={key} data-ready={ready} data-waiting={text === "Waiting"}>
      <Icon name={ready ? "check" : "hands"} size={21} />
      <div><b>{key === "left" ? "Left" : "Right"} hand</b><span>{text}</span></div>
    </div>;
  })}</div>;
}
