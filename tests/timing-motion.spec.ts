import { expect, test } from "@playwright/test";
import { camera, initialTimer, type Pair, type Timer } from "../src/features/timer/engine";
import { createTimerSession } from "../src/features/timer/session";
import { createContactClassifier } from "../src/features/vision/contact";
import { calibrationObservation, contactProfile, flatReference, placement } from "./support/calibration-observations";

function palm(offset = 0, step = Math.abs(offset), area = 1) {
  return { x: 0.25 + offset * 0.1, y: 0.7, width: 0.1, step, area, reacquired: false };
}
type Sample = ReturnType<typeof palm> | null;
function frame(timer: Timer, time: number, left: Sample = palm(), right: Sample = palm(), age = 5) {
  function reading(sample: Sample, shift: number): Pair["left"] {
    const active = sample && sample.area === 1;
    return { placement: placement(shift ? 1 : 0), feature: sample ? { ...sample, x: sample.x + shift } : undefined,
      raw: active ? "active" : "unknown", stable: active ? "active" : "unknown",
      fresh: true, observedAtMs: time, evidenceAtMs: active ? time : null, confirmedAtMs: active ? time : null };
  }
  return camera(timer, { left: reading(left, 0), right: reading(right, 0.5) }, "standard", time, time + age, 500);
}
function ready() {
  let timer = initialTimer();
  for (let time = 100; time <= 600; time += 100) timer = frame(timer, time);
  expect(timer.phase).toBe("armed");
  return timer;
}

for (const side of ["left", "right"]) test(side + " palm starts inside the active region and must reverse to stop", () => {
  const move = (timer: Timer, time: number, hand: Sample) =>
    side === "left" ? frame(timer, time, hand) : frame(timer, time, palm(), hand);
  const candidate = move(ready(), 640, palm(0.12));
  expect(candidate.phase).toBe("armed");
  const started = move(candidate, 680, palm(0.12, 0));
  expect(started.departed).toBe(side);
  expect(started.start).toEqual({ evidence: 640, confirmed: 680 });
  const held = move(started, 720, palm(0.12, 0));
  expect(held.motion?.arrival).toBeNull();
  const back = move(held, 760, palm(0.03, 0.09));
  expect(move(back, 800, palm(0.01, 0.02)).stop).toEqual({ evidence: 760, confirmed: 800 });
});

test("fast coherent exit survives subsequent occlusion and immediate bilateral arrival", () => {
  const started = frame(ready(), 640, palm(0.22), null);
  expect(started.start).toEqual({ evidence: 640, confirmed: 640 });
  const lost = frame(started, 680, null, null);
  expect(lost.phase).toBe("running");
  const back = frame(lost, 710, palm(0.1), palm(0.1));
  const stopped = frame(back, 750, palm(0.05), palm(0.06));
  expect(stopped.stop).toEqual({ evidence: 710, confirmed: 750 });
  expect(frame(stopped, 780).stop).toEqual(stopped.stop);
});

test("slow departure, jitter, outlier rejection and recovery with opposite hand lost", () => {
  let timer = ready();
  for (const d of [0.01, -0.02, 0.01, 0.2, 0]) {
    timer = frame(timer, timer.motion!.time + 40, palm(d, 0.01));
    expect(timer.phase).toBe("armed");
  }
  for (const d of [0.03, 0.06, 0.09, 0.12]) timer = frame(timer, timer.motion!.time + 40, palm(d, 0.03));
  expect(timer.start).toEqual({ evidence: 880, confirmed: 960 });
  const pending = frame(ready(), 650, palm(0.12), null);
  expect(frame(pending, 700, palm(0.13), null).phase).toBe("running");
  expect(frame(pending, 700, null, null).phase).toBe("idle");
  expect(frame(ready(), 650, palm(0.3), palm(), 251).phase).toBe("idle");
});

test("return needs simultaneous coverage and rejects brief crossings, gaps and stale observations", () => {
  let timer = frame(ready(), 640, palm(1, 1, 0), palm(1, 1, 0));
  timer = frame(timer, 680, palm(), palm(0.4, 0.6, 0.81));
  expect(timer.motion?.arrival).toBeNull();
  timer = frame(timer, 720, palm(), palm(0.3));
  expect(timer.motion?.arrival).toBe(720);
  timer = frame(timer, 760, palm(), palm(-0.1));
  expect(timer.motion?.rejection).toContain("Moving through");
  timer = frame(timer, 800, null, null);
  timer = frame(timer, 840);
  timer = frame(timer, 880, palm(), palm(), 260);
  expect(timer.motion?.arrival).toBeNull();
  timer = frame(timer, 1200);
  timer = frame(timer, 1400);
  expect(timer.phase).toBe("running");
  expect(frame(timer, 1450).stop).toEqual({ evidence: 1400, confirmed: 1450 });
});

test("precision timing ignores fingertips and processes sub-100 ms movement before diagnostics refresh", () => {
  const classifier = createContactClassifier(contactProfile());
  const session = createTimerSession();
  function observe(time: number, shift = 0) {
    const frame = calibrationObservation(time, time, shift);
    frame.hands[0].landmarks[8].y += time % 200 ? 0.15 : 0;
    session.observe(classifier.observe(frame, time + 5, flatReference), time, time + 8, 0.75, time + 5);
  }
  for (let time = 100; time <= 1500; time += 100) observe(time);
  expect(session.snapshot().timer.phase).toBe("armed");
  observe(1520, 0.012);
  observe(1540, 0.013);
  expect(session.snapshot().timer.start).toEqual({ evidence: 1520, confirmed: 1540 });
  session.paint("running", 1551);
  observe(1560);
  expect(session.displayTime(1570)).toBe(1560);
  observe(1580);
  session.paint("stopped", 1591);
  observe(1600);
  expect(session.diagnostics()).toMatchObject({ interval: 20, departure: { result: 1545, paint: 1551 }, arrival: { result: 1585, paint: 1591 } });
  expect(session.trialFrame(1000)).toMatchObject({ start: 520, startConfirmed: 540, stop: 560, stopConfirmed: 580 });
  expect(session.snapshot().solves.map(solve => solve.elapsedMs)).toEqual([40]);
  expect(session.diagnostics().inference).toBe(1605);
});

test("rearming accepts a fresh lift with substantial overlap before the overlay settles", () => {
  const running = frame(ready(), 640, palm(0.3));
  const stopped = frame(frame(running, 680), 720);
  expect(stopped.blocked).toBe(true);
  expect(frame(stopped, 760).blocked).toBe(true);
  const cleared = frame(stopped, 800, palm(0.4, 0.4, 0.83));
  expect(cleared.blocked).toBe(false);
  expect(frame(cleared, 900).phase).toBe("priming");
});

test("start and arrival preferences vary independently without changing readiness", () => {
  const sample = (timer: Timer, time: number, offset: number, start: number, stop: number) => {
    const reading = { fresh: true, observedAtMs: time, raw: "unknown", stable: "unknown", evidenceAtMs: null, confirmedAtMs: null } as const;
    return camera(timer, { left: { ...reading, placement: placement(0), feature: palm(offset, 0.1, 0.92) },
      right: { ...reading, placement: placement(1), feature: palm(5, 0) } }, "standard", time, time, 500, 1, { start, stop });
  };
  for (const start of [0.08, 0.15]) for (const stop of [0.9, 0.95]) {
    let timer = ready();
    for (const time of [650, 700]) timer = sample(timer, time, 0.1, start, stop);
    expect(timer.phase).toBe(start === 0.08 ? "running" : "armed");
    if (start === 0.15) continue;
    for (const time of [750, 800]) timer = sample(timer, time, 0, start, stop);
    expect(timer.phase).toBe(stop === 0.9 ? "stopped" : "running");
  }
});

test("one short aligned reach survives immediate loss while inconsistent landmarks do not", () => {
  const quick = frame(ready(), 645, palm(0.14));
  expect(frame(quick, 690, null, null).start).toEqual({ evidence: 645, confirmed: 645 });
  const noisy = frame(ready(), 645, palm(0.14, 0.06));
  expect(frame(noisy, 690, null, null).start).toBeNull();
});

test("a brief bilateral tracking gap after stopping cannot rearm resting hands", () => {
  const running = frame(ready(), 640, palm(0.3));
  let timer = frame(frame(running, 680), 720);
  timer = frame(timer, 760, null, null);
  for (let time = 800; time <= 1600; time += 40) timer = frame(timer, time);
  expect(timer.phase).toBe("stopped");
  expect(timer.blocked).toBe(true);
  expect(frame(timer, 1640, palm(0.4)).blocked).toBe(false);
});
