import { expect, test } from "@playwright/test";
import { initialRegions } from "../src/features/calibration/geometry";
import { createContactClassifier } from "../src/features/vision/contact";
import type { Sensitivity } from "../src/features/vision/virtual-sensor";
import { calibrationObservation, contactProfile } from "./support/calibration-observations";

function setup(sensitivity: Sensitivity = "balanced") {
  const detector = createContactClassifier({ regions: initialRegions, camera: { width: 640, height: 480 }, sensitivity });
  let sequence = 0;
  function frame(time: number, left: number | null = 0, right: number | null = 0, lift = 0, varied = false) {
    const observation = calibrationObservation(++sequence, time, lift);
    observation.hands = observation.hands.filter((hand, i) => {
      const dx = i ? right : left;
      if (dx === null) return false;
      const center = i ? 0.76 : 0.24;
      hand.landmarks.forEach((point, j) => {
        if (varied) {
          const angle = (i ? -0.55 : 0.75) + Math.sin(time) * 0.1;
          const x = (point.x - center) * (i ? 0.75 : 1.25), y = (point.y - 0.71) * 0.75;
          point.x = center + x * Math.cos(angle) - y * Math.sin(angle) + 0.003 * Math.sin(j + time);
          point.y = 0.71 + (x * Math.sin(angle) + y * Math.cos(angle)) / 0.75;
          if ([4, 8, 12, 16, 20].includes(j)) point.y = time % 2 ? 1.02 : 0.5;
        }
        point.x += dx;
      });
      return true;
    });
    if (sequence % 2) observation.hands.reverse();
    return detector.observe(observation, time + 5);
  }
  return { detector, frame };
}

test("standard accepts rotated, differently sized palms and noisy fingers at varied locations", () => {
  for (const x of [-0.08, 0, 0.075]) {
    const { frame } = setup();
    for (const t of [0, 43, 91, 131, 180, 251, 301]) {
      const result = frame(t, x, -x, 0, true);
      if (t >= 240) expect([result.left.stable, result.right.stable]).toEqual(["active", "active"]);
    }
  }
});

test("standard can activate stationary hover while precision distinguishes or rejects it", () => {
  const { frame } = setup();
  frame(-120, 0, 0, 0.06);
  frame(0, 0, 0, 0.06);
  expect(frame(130, 0, 0, 0.06).left.stable).toBe("active");
  const precision = createContactClassifier(contactProfile());
  expect(precision.observe(calibrationObservation(1, 0, 0.06), 5).left.raw).toBe("released");
  const bent = calibrationObservation(2, 120);
  bent.hands[0].landmarks[0].x += 0.025;
  expect(precision.observe(bent, 125).left.reason).toContain("orientation");
});

test("one palm activates one region and missing or contested observations cannot release", () => {
  const { frame } = setup();
  frame(-120, null);
  frame(0, null);
  const right = frame(130, null);
  expect([right.left.stable, right.right.stable]).toEqual(["unknown", "active"]);
  expect(frame(190, null, null).right.raw).toBe("unknown");
  expect(frame(230, null).right.stable).toBe("unknown");
  frame(260, 0, null);
  frame(370, 0, null);
  expect(frame(510, 0, null).left.stable).toBe("active");
  expect(frame(550, 0, -0.52).left.reason).toContain("Ambiguous");
});

test("fast reach, crossing, prolonged absence and independent reacquisition", () => {
  const { frame } = setup();
  frame(-120);
  frame(0);
  frame(130);
  expect(frame(170, 0.17).left.raw).toBe("released");
  const reached = frame(215, 0.215);
  expect(reached.left).toMatchObject({ stable: "released", evidenceAtMs: 170, confirmedAtMs: 215 });
  expect(reached.right.stable).toBe("active");
  expect(frame(260, 0.25, -0.21).left.stable).toBe("unknown");
  frame(320, 0.31, -0.31);
  frame(400, null, null);
  expect(frame(5500, 0.49, -0.43).left.stable).toBe("unknown");
  frame(5650, 0.49, -0.43);
  const returned = frame(5780, 0.49, -0.43);
  expect([returned.left.stable, returned.right.stable]).toEqual(["active", "active"]);
});

test("partial placement cannot activate, edge jitter is bounded and stale evidence expires", () => {
  const { frame, detector } = setup();
  for (const t of [0, 125, 250]) expect(frame(t, 0.145).left.stable).toBe("unknown");
  for (const t of [310, 440, 570, 700]) frame(t, 0.13);
  expect(frame(830, 0.134).left.stable).toBe("active");
  expect(frame(880, 0.162).left.raw).toBe("released");
  expect(frame(930, 0.162).left.stable).toBe("released");
  expect(detector.read(1200).left.fresh).toBe(false);
});

test("both sensors release on sustained visible lift and settle again at a different location", () => {
  const { frame } = setup();
  frame(-120);
  frame(0);
  frame(125);
  frame(180, 0, 0, 0.12);
  const lift = frame(240, 0, 0, 0.15);
  expect([lift.left.stable, lift.right.stable]).toEqual(["released", "released"]);
  expect(frame(300, -0.1, 0.1).left.stable).toBe("unknown");
  for (const t of [430, 560, 690]) frame(t, -0.1, 0.1);
  expect(frame(820, -0.1, 0.1).left.stable).toBe("active");
});

test("release presets leave dwell independent and passing through a region cannot accumulate placement time", () => {
  for (const sensitivity of ["responsive", "balanced", "deliberate"] as const) {
    const { frame } = setup(sensitivity);
    frame(0);
    expect(frame(90).left.stable).toBe("unknown");
    expect(frame(135).left.stable).toBe("unknown");
    expect(frame(185).left.stable).toBe("unknown");
    expect(frame(245).left.stable).toBe("active");
    expect(frame(310, 0.014).left.raw).toBe(sensitivity === "responsive" ? "released" : "unknown");
  }
  const { frame } = setup();
  for (let i = 0; i < 6; i++) expect(frame(i * 50, -0.125 + 0.05 * i).left.stable).toBe("unknown");
});

test("even deliberate releases a sustained 0.94-width shift", () => {
  const { frame } = setup("deliberate");
  frame(0);
  frame(120);
  frame(240);
  expect(frame(290, 0, 0, 0.1).left.raw).toBe("released");
  expect(frame(340, 0, 0, 0.1).left.stable).toBe("released");
});

test("slow drift and reversals inside a region cannot hold activation", () => {
  for (const path of [[0.003, 0.006, 0.009, 0.012, 0.0165, 0.018], [0.007, -0.007, 0.007, -0.007, 0.007, -0.007]]) {
    const { frame } = setup();
    frame(0);
    frame(120);
    expect(frame(240).left.stable).toBe("active");
    const samples = path.map((x, i) => frame(300 + i * 55, x).left);
    expect(samples.every(item => item.metrics?.overlap === 1)).toBeTruthy();
    expect(samples.some(item => item.stable === "released")).toBeTruthy();
  }
});

test("one noisy frame does not confirm departure and loss clears placement", () => {
  const { frame } = setup();
  frame(0);
  frame(120);
  expect(frame(240).left.motion?.baseline).toBeTruthy();
  frame(290, 0.025);
  for (const t of [340, 390, 440]) expect(frame(t).left.stable).not.toBe("released");
  expect(frame(490, null).left.stable).toBe("unknown");
  expect(frame(540, -0.06).left.motion?.baseline).toBeNull();
  frame(660, -0.06);
  expect(frame(780, -0.06).left.motion?.baseline?.x).toBeCloseTo(0.18, 2);
});

test("small repeated centroid jitter with a long cumulative path stays active", () => {
  const { frame } = setup();
  frame(0);
  frame(120);
  frame(240);
  for (let i = 1; i <= 20; i++) {
    const item = frame(240 + 34 * i, i % 2 ? 0.002 : -0.002).left;
    expect(item.stable).toBe("active");
    if (i > 8) expect(item.motion?.path).toBeGreaterThan(0.24);
  }
});
