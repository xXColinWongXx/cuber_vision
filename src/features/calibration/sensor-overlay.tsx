import { useRef, useState, type PointerEvent } from "react";
import { changeRegion, sensors, sourcePoint, type Point, type Region, type Regions, type Sensor } from "./geometry";
import { orientPoint } from "../camera/preview-transform";
import styles from "./calibration.module.css";

import type { ContactObservation } from "../vision/contact";

type Props = { messages?: Record<Sensor, string>; polygon: boolean; reading?: Record<Sensor, ContactObservation> | null; regions: Regions; editable: boolean; mirrored: boolean; flipped: boolean; occupied: { left: boolean; right: boolean }; width: number; height: number; onChange: (regions: Regions) => void };
export function SensorOverlay({ messages, polygon, reading, regions, editable, mirrored, flipped, occupied, width, height, onChange }: Props) {
  const [selected, setSelected] = useState<Sensor>("left");
  const overlay = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; sensor: Sensor; start: Point; region: Region; resize: boolean; mirrored: boolean; flipped: boolean } | null>(null);
  function position(event: PointerEvent) { return overlay.current ? sourcePoint({ x: event.clientX, y: event.clientY }, overlay.current.getBoundingClientRect(), { width, height }, mirrored, flipped) : null; }
  function begin(event: PointerEvent<HTMLButtonElement>, sensor: Sensor, resize: boolean) {
    if (!editable || drag.current || event.button !== 0) return;
    const start = position(event);
    if (!start) return;
    event.preventDefault();
    setSelected(sensor);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, sensor, start, region: regions[sensor], resize, mirrored, flipped };
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current, point = position(event);
    if (!editable || !active || !point || active.pointer !== event.pointerId || active.mirrored !== mirrored || active.flipped !== flipped) return;
    const next = changeRegion(regions, active.sensor, active.region, { x: point.x - active.start.x, y: point.y - active.start.y }, active.resize, mirrored, flipped);
    if (next) onChange(next);
  }
  const end = () => { drag.current = null; };
  return <div ref={overlay} className={styles.overlay} aria-label="Virtual sensor regions">
    {polygon && <svg viewBox="0 0 1 1" preserveAspectRatio="none" width="100%" height="100%" aria-hidden="true">
      {sensors.map(sensor => <polygon key={sensor} fill="#58dfff40" stroke="#58dfff" vectorEffect="non-scaling-stroke" strokeWidth="2" points={reading?.[sensor].metrics?.polygon?.map(point => {
        const p = orientPoint(point, mirrored, flipped);
        return p.x + "," + p.y;
      }).join(" ")} />)}
    </svg>}
    {sensors.map((sensor) => {
      const state = reading === undefined ? undefined : reading?.[sensor].stable ?? "unknown";
      const message = messages?.[sensor];
      const ready = message ? message === "Ready" || message === "Hand recognized" : state === "active" || state === "contact";
      const label = message === "Hand recognized" ? "Recognized" : message === "Ready" ? message : message ? "sensor" : state;
      const r = regions[sensor];
      const corner = orientPoint({ x: r.x + (mirrored ? r.width : 0), y: r.y + (flipped ? r.height : 0) }, mirrored, flipped);
      return <div key={sensor} className={`${styles.region} ${editable && selected === sensor ? styles.selected : ""}`} data-sensor={sensor} data-state={state} data-ready={ready} style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%`, width: `${r.width * 100}%`, height: `${r.height * 100}%` }}>
        <span className={styles.sensorLabel}>{state ? `${sensor === "left" ? "L" : "R"} · ${label}` : `${sensor === "left" ? "Left" : "Right"} sensor${occupied[sensor] ? " · occupied" : ""}`}</span>
        {editable && <>
          <button type="button" className={styles.move} aria-label={`Move ${sensor} sensor by dragging; numeric controls below`} onPointerDown={(event) => begin(event, sensor, false)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} tabIndex={-1} />
          <button type="button" className={styles.resize} aria-label={`Resize ${sensor} sensor by dragging; numeric controls below`} onPointerDown={(event) => begin(event, sensor, true)} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} tabIndex={-1}>↘</button>
        </>}
      </div>;
    })}
  </div>;
}
