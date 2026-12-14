import { expect, test } from "@playwright/test";
import { createFlatReference } from "../src/features/calibration/flat-reference";
import { initialRegions, palmGeometry } from "../src/features/calibration/geometry";
import { createContactClassifier } from "../src/features/vision/contact";
import { palmArea } from "../src/features/vision/palm-area";
import { camera, initialTimer } from "../src/features/timer/engine";
import { calibrationObservation, flatReference } from "./support/calibration-observations";

type Frame = ReturnType<typeof calibrationObservation>;
type Hand = Frame["hands"][number];
const regions = { ...initialRegions, right: { x: 0.42, width: 0.5, y: 0.55, height: 0.35 } };
const setup = { regions, camera: { width: 640, height: 480, deviceId: "test", facingMode: "" }, sensitivity: "balanced" as const };

function rotate(hand: Hand, angle: number, axis: "x" | "y" = "x") {
  const a = angle * Math.PI / 180;
  for (const p of hand.worldLandmarks) {
    const old = p[axis];
    p[axis] = old * Math.cos(a) - p.z * Math.sin(a);
    p.z = old * Math.sin(a) + p.z * Math.cos(a);
  }
}
function bend(hand: Hand, angle = 90) {
  const p = hand.worldLandmarks;
  for (const k of [5, 9, 13, 17]) {
    for (let j = 1; j <= 3; j++) {
      const a = (j - 1) * angle * Math.PI / 180;
      p[k + j].y = p[k + j - 1].y - 0.023 * Math.cos(a);
      p[k + j].z = p[k + j - 1].z + 0.023 * Math.sin(a);
    }
  }
}
function move(hand: Hand, x: number, scale = 1) {
  const origin = hand.landmarks[0].x;
  for (const p of hand.landmarks) p.x = x + (p.x - origin) * scale;
}
function fivePercent(hand: Hand) {
  move(hand, 0.4 + 0.1 * (1 - Math.sqrt(0.1)), 2.5);
  const palm = palmGeometry(hand, 640, 480)!;
  expect(palmArea(palm.anchors, regions.left)!.fraction).toBeCloseTo(0.05, 4);
  expect(palmArea(palm.anchors, regions.right)!.fraction).toBeGreaterThan(0.8);
}
function sequence() {
  const detector = createContactClassifier(setup);
  let timer = initialTimer();
  let time = 0;
  function step(change?: (hands: Hand[]) => void, shift = 0) {
    time += 50;
    const frame = calibrationObservation(time, time, shift);
    change?.(frame.hands);
    const pair = detector.observe(frame, time + 5, flatReference);
    timer = camera(timer, pair, "standard", time, time + 5, 500, 0.75);
    return timer;
  }
  function run() {
    for (let i = 0; i < 20; i++) step();
    expect(timer.phase).toBe("armed");
    expect(step(h => h.forEach(hand => bend(hand)), 0.03).phase).toBe("running");
    step(h => h.splice(0));
  }
  return { step, run };
}

const invalid: Record<string, (hands: Hand[]) => void> = {
  vertical: h => h.forEach(hand => rotate(hand, 90, "y")),
  sideways: h => h.forEach(hand => rotate(hand, 90)),
  inverted: h => h.forEach(hand => rotate(hand, 180)),
  "one vertical": h => rotate(h[1], 90),
  "one gripping": h => bend(h[0]),
  "palm-down cube grip": h => h.forEach(hand => bend(hand)),
  "folded at knuckles": h => {
    for (const k of [5, 9, 13, 17]) for (let j = 1; j <= 3; j++) {
      const p = h[0].worldLandmarks[k + j];
      p.y = -0.11;
      p.z = 0.023 * j;
    }
  },
  "5% left and both substantially right": h => fivePercent(h[0]),
  "both right": h => move(h[0], 0.61),
  "both left": h => move(h[1], 0.16),
  "one spanning both": h => { h.pop(); move(h[0], 0.41, 4); },
  "ambiguous identity": h => { h[1].detectionIndex = 0; },
  "wrong handedness": h => { h[0].handedness = h[1].handedness; },
  "missing 3D": h => { h[0].worldLandmarks = []; },
  "collapsed plane": h => { h[1].worldLandmarks.fill(h[1].worldLandmarks[0]); },
};
for (const [name, change] of Object.entries(invalid)) test(name + " cannot prime or stop", () => {
  const idle = sequence();
  for (let i = 0; i < 24; i++) expect(idle.step(change).phase).toBe("idle");
  const solve = sequence();
  solve.run();
  expect(solve.step().motion?.arrival).not.toBeNull();
  for (let i = 0; i < 12; i++) {
    const state = solve.step(change);
    expect(state.phase).toBe("running");
    expect(state.motion?.arrival).toBeNull();
  }
});

test("natural curvature, moderate tilt, new locations and swapped order permit placement", () => {
  const { step } = sequence();
  function natural(h: Hand[]) {
    move(h[0], 0.15);
    move(h[1], 0.83);
    for (const hand of h) { bend(hand, 15); rotate(hand, 24); }
  }
  for (let i = 0; i < 20; i++) step(h => { natural(h); if (i % 2) h.reverse(); });
  expect(step(natural).phase).toBe("armed");
  expect(step(natural, 0.03).phase).toBe("running");
  expect(step(h => h.forEach(hand => bend(hand))).phase).toBe("running");
  expect(step(h => bend(h[1])).phase).toBe("running");
  const first = step(natural);
  expect(first.phase).toBe("running");
  const stopped = step(natural);
  expect(stopped.stop).toEqual({ evidence: first.motion!.time, confirmed: first.motion!.time + 50 });
});

test("fresh calibration is required and only stable open opposing normals produce a reference", () => {
  const detector = createContactClassifier(setup);
  const flat = createFlatReference(setup.camera);
  let timer = initialTimer();
  for (let t = 50; t <= 2000; t += 50) {
    const frame = calibrationObservation(t, t);
    if (t < 1000) bend(frame.hands[1]);
    const pair = detector.observe(frame, t + 5);
    timer = camera(timer, pair, "standard", t, t + 5, 500, 0.75);
    expect(timer.phase).toBe("idle");
    if (!flat.read()) expect(flat.add(pair, t)).toBe(t === 1500);
  }
  expect(flat.read()?.left.normal[2]).toBeCloseTo(-1);
  expect(flat.read()?.right.normal[2]).toBeCloseTo(1);
});

test("stable-only, stale and mismatched observations cannot begin or complete timing", () => {
  const detector = createContactClassifier(setup);
  const solve = sequence();
  solve.run();
  let running = solve.step();
  for (let time = 1200; time <= 1650; time += 50) {
    const fresh = detector.observe(calibrationObservation(time, time), time + 4, flatReference);
    const left = { ...fresh.left, raw: "active" as const, stable: "active" as const, evidenceAtMs: 100, confirmedAtMs: 400 };
    const right = { ...fresh.right, raw: "active" as const, stable: "active" as const, evidenceAtMs: 100, confirmedAtMs: 400 };
    const invalid = [
      { ...left, feature: undefined, placement: undefined }, { ...left, observedAtMs: time - 50 },
      { ...left, placement: { ...left.placement!, inside: false } }, { ...left, feature: { ...left.feature!, area: 0.05 } },
    ];
    const pair = { left: invalid[(time / 50) % invalid.length], right };
    expect(camera(initialTimer(), pair, "standard", time, time + 4).phase).toBe("idle");
    running = camera(running, pair, "standard", time, time + 4);
    expect(running.phase).toBe("running");
    expect(running.motion?.arrival).toBeNull();
  }
});

test("ineligible posture resets the full priming interval and cannot backdate arrival", () => {
  const { step } = sequence();
  for (let i = 0; i < 13; i++) step();
  expect(step().phase).toBe("priming");
  expect(step(h => bend(h[0])).phase).toBe("idle");
  for (let i = 0; i < 10; i++) expect(step().phase).toBe("priming");
  expect(step().phase).toBe("armed");
  expect(step(undefined, 0.04).phase).toBe("running");
  for (let i = 0; i < 6; i++) expect(step(h => rotate(h[0], 90)).phase).toBe("running");
  const first = step();
  expect(first.phase).toBe("running");
  expect(step().stop?.evidence).toBe(first.motion!.time);
});
