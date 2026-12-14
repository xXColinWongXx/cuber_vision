import { placement } from "./support/calibration-observations";
import { expect, test } from "@playwright/test";
import { camera, defaultHolds, durations, primingProgress, formatTime, initialTimer, interrupt, keyboard, type Pair, type Timer } from "../src/features/timer/engine";
import { createTimerSession } from "../src/features/timer/session";
import type { ContactObservation } from "../src/features/vision/contact";

type State = Pair["left"]["stable"];
function reading(time: number, stable: State = "active", evidence = time, confirmed = time): Pair["left"] {
  return { fresh: true, observedAtMs: time, raw: stable, stable, evidenceAtMs: stable === "unknown" ? null : evidence, confirmedAtMs: stable === "unknown" ? null : confirmed };
}
function observed(item: Pair["left"], id: number) {
  const offset = item.raw === "released" ? item.stable === "unknown" ? 0.12 : 0.4 : 0;
  const feature = item.raw === "unknown" || item.evidenceAtMs! > item.observedAtMs! ? undefined :
    { x: 0.25 + id * 0.5 + offset * 0.1, y: 0.7, width: 0.1, step: offset, area: offset === 0.4 ? 0 : 1, reacquired: false };
  return { ...item, feature, placement: placement(id) };
}
function sample(timer: Timer, time: number, left = reading(time), right = reading(time)) {
  return camera(timer, { left: observed(left, 0), right: observed(right, 1) }, "standard", time, time + 10, 500);
}
function armed() {
  let state = initialTimer();
  for (const t of [100, 225, 349, 469, 599, 600]) state = sample(state, t, reading(t, "active", 0, 100), reading(t, "active", 0, 100));
  expect(state.phase).toBe("armed");
  return state;
}

test("priming needs uninterrupted independent evidence and rejects early releases", () => {
  const idle = initialTimer();
  expect(idle.phase).toBe("idle");
  expect(sample(idle, 10, reading(10, "unknown")).phase).toBe("idle");
  const priming = sample(idle, 100);
  expect(priming.phase).toBe("priming");
  expect(sample(priming, 300, reading(300, "released")).phase).toBe("idle");
  expect(sample(priming, 500, reading(500, "unknown")).phase).toBe("idle");
  expect(sample(armed(), 660, reading(660, "unknown")).phase).toBe("idle");
});

for (const side of ["left", "right"] as const) test(side + " release starts, occlusion continues and only new confirmed return stops", () => {
  const frame = (timer: Timer, time: number, hand: Pair["left"], other = reading(time, "active", 0, 100)) =>
    side === "left" ? sample(timer, time, hand, other) : sample(timer, time, other, hand);
  const pending = frame(armed(), 670, { ...reading(670, "unknown"), raw: "released", evidenceAtMs: 670 });
  expect(pending.phase).toBe("armed");
  const running = frame(pending, 730, reading(730, "released", 670));
  expect(running.start).toEqual({ evidence: 670, confirmed: 730 });
  expect(frame(running, 780, reading(780, "active", 0, 100)).phase).toBe("running");
  expect(frame(running, 840, reading(840, "unknown"), reading(840, "unknown")).phase).toBe("running");
  expect(frame(running, 910, reading(910, "unknown")).phase).toBe("running");
  expect(frame(running, 1180, reading(1180, "active", 940), reading(800)).phase).toBe("running");
  const returned = frame(running, 1000, reading(1000, "active", 940), reading(1000));
  expect(returned.phase).toBe("running");
  const confirmed = frame(returned, 1120, reading(1120), reading(1120));
  const stopped = frame(confirmed, 1240, reading(1240, "active", 940, 1180), reading(1240, "active", 1000));
  expect(stopped.stop).toEqual({ evidence: 1000, confirmed: 1120 });
  expect(sample(stopped, 1350).phase).toBe("stopped");
  const cleared = sample(stopped, 1400, reading(1400, "released"));
  expect(sample(cleared, 1550).phase).toBe("priming");
});

test("precision, stale frames, invalid timestamp order and interruptions", () => {
  const contact = reading(650, "contact");
  const pair = { left: observed(contact, 0), right: observed(contact, 1) };
  expect(camera(initialTimer(), pair, "precision", 650, 655).phase).toBe("priming");
  expect(camera(initialTimer(), pair, "precision", 650, 1000).phase).toBe("idle");
  expect(camera(armed(), pair, "precision", 650, 655).phase).toBe("interrupted");
  expect(sample(armed(), 680, reading(680, "released", 690)).phase).toBe("idle");
  const running = sample(armed(), 700, reading(700, "released", 650));
  for (const reason of ["Camera stopped", "Page hidden", "Tracking stopped"]) {
    const aborted = interrupt(running, reason);
    expect(sample(aborted, 900)).toMatchObject({ phase: "interrupted", reason, stop: null });
  }
});

test("keyboard hold, repeats, early release, isolation and restart", () => {
  const idle = initialTimer("keyboard");
  const priming = keyboard(idle, "down", 30);
  expect(keyboard(priming, "up", 529).phase).toBe("idle");
  expect(keyboard(priming, "down", 400)).toBe(priming);
  const ready = keyboard(priming, "hold", 530);
  expect(ready.phase).toBe("armed");
  const running = keyboard(ready, "up", 580);
  expect(sample(running, 590)).toBe(running);
  expect(keyboard(armed(), "down", 620).phase).toBe("armed");
  const stopped = keyboard(running, "down", 600);
  expect(stopped.stop?.evidence).toBe(600);
  expect(keyboard(stopped, "down", 610)).toBe(stopped);
  expect(keyboard(keyboard(stopped, "up", 615), "down", 620).phase).toBe("priming");
});

test("session handles duplicate and out-of-order frames, cancellation and late callbacks", () => {
  const session = createTimerSession();
  session.configure({ camera: 500, keyboard: 500 });
  function send(time: number, state: State) {
    const make = (sensor: "left" | "right"): ContactObservation => ({
      ...observed(reading(time, state), sensor === "left" ? 0 : 1), sensor, reason: "", mode: "standard", metrics: null, issue: null, separation: null,
    });
    session.observe({ left: make("left"), right: make("right") }, time, time + 5);
  }
  for (const time of [0, 125, 250, 375, 500]) send(time, "active");
  send(500, "released");
  send(470, "released");
  expect(session.snapshot().timer.phase).toBe("armed");
  send(550, "released");
  session.select("keyboard");
  expect(session.snapshot().timer.phase).toBe("running");
  session.reset();
  send(600, "active");
  expect(session.snapshot().timer.phase).toBe("idle");
  expect(session.snapshot().solves).toHaveLength(0);
});

test("centiseconds truncate consistently across minute boundaries", () => {
  expect([0, 9, 12, 59999, 60000, 621234].map(formatTime)).toEqual(["0.00", "0.00", "0.01", "59.99", "1:00.00", "10:21.23"]);
});

test("precision starts from confirmed release and allows a continuously observed opposite palm", () => {
  let timer = initialTimer();
  const frame = (time: number, left: Pair["left"]) => {
    timer = camera(timer, { left: observed(left, 0), right: observed(reading(time, "contact", 0, 100), 1) }, "precision", time, time + 50, 500);
    return timer;
  };
  for (const time of [100, 200, 300, 400, 500, 600]) frame(time, reading(time, "contact", 0, 100));
  expect(frame(670, reading(670, "released", 620)).phase).toBe("running");
  expect(frame(710, reading(710, "unknown")).phase).toBe("running");
  expect(frame(750, reading(750, "contact")).phase).toBe("running");
  expect(frame(875, reading(875, "contact", 750)).stop?.evidence).toBe(750);
});

test("session completion metadata is unique and idle resets retain results", () => {
  const session = createTimerSession();
  session.select("keyboard");
  const t = performance.now() + 100;
  for (const offset of [0, 2000]) {
    session.key("down", t + offset);
    session.tick(t + offset + 510);
    session.key("up", t + offset + 525);
    session.key("down", t + offset + 880);
    session.key("down", t + offset + 910);
    session.key("up", t + offset + 950);
  }
  session.reset();
  const { solves } = session.snapshot();
  expect(solves).toHaveLength(2);
  expect(solves[0].id).not.toBe(solves[1].id);
  expect(solves[1]).toMatchObject({ valid: true, method: "keyboard", detection: null, elapsedMs: 355 });
  expect(Number.isFinite(Date.parse(solves[1].completedAt))).toBeTruthy();
});

test("camera and keyboard defaults, duration choices and elapsed progress", () => {
  expect(defaultHolds).toEqual({ camera: 1000, keyboard: 500 });
  const pair = (t: number) => ({ left: observed(reading(t), 0), right: observed(reading(t), 1) });
  const pending = camera(initialTimer(), pair(200), "standard", 200, 210);
  expect(camera(pending, pair(1199), "standard", 1199, 1200).phase).toBe("priming");
  expect(camera(pending, pair(1200), "standard", 1200, 1210).phase).toBe("armed");
  for (const duration of durations) {
    const held = keyboard(initialTimer("keyboard"), "down", 200, duration);
    expect(primingProgress(held, 200 + duration / 2, duration)).toBe(0.5);
    expect(keyboard(held, "up", 199 + duration, duration).phase).toBe("idle");
    expect(keyboard(held, "up", 200 + duration, duration).phase).toBe("running");
    expect(camera(pending, pair(200 + duration), "standard", 200 + duration, 210 + duration, duration).phase).toBe("armed");
  }
});

test("changing active hold clears pending time and armed or running holds stay locked", () => {
  const session = createTimerSession();
  session.select("keyboard");
  const now = Math.ceil(performance.now()) + 10;
  session.key("down", now);
  session.configure({ camera: 750, keyboard: 1500 });
  expect(session.snapshot().timer.phase).toBe("idle");
  session.key("up", now + 1000);
  session.key("down", now + 1050);
  session.tick(now + 2000);
  expect(session.snapshot().timer.phase).toBe("priming");
  session.tick(now + 2550);
  session.configure(defaultHolds);
  expect(session.snapshot().holds.keyboard).toBe(1500);
  session.key("up", now + 2600);
  session.configure(defaultHolds);
  expect(session.snapshot().timer.phase).toBe("running");
  expect(session.snapshot().holds.camera).toBe(750);
});
