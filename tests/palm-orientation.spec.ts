import { expect, test } from "@playwright/test";
import { createCollector } from "../src/features/calibration/sampling";
import { compatible, createFlatReference } from "../src/features/calibration/flat-reference";
import { initialRegions } from "../src/features/calibration/geometry";
import { orientPoint } from "../src/features/camera/preview-transform";
import { camera, initialTimer } from "../src/features/timer/engine";
import { createContactClassifier } from "../src/features/vision/contact";
import type { HandObservation } from "../src/features/vision/hand-observation";
import { posture, sensorIssue, type Reference } from "../src/features/vision/placement";

const config = { regions: initialRegions, camera: { width: 1280, height: 720 }, sensitivity: "balanced" as const };
const aspect = 720 / 1280;
const down: Reference = { left: { label: "Left", normal: [0, 0, 1] }, right: { label: "Right", normal: [0, 0, -1] } };
const up: Reference = { left: { label: "Left", normal: [0, 0, -1] }, right: { label: "Right", normal: [0, 0, 1] } };

function hands(time: number, leftUp = false, rightUp = false, tilt = 0, lift = 0): HandObservation {
  return {
    sessionId: 1, frame: { source: "video-frame", sequence: time, observedAtMs: time, mediaTimeSeconds: time / 1000,
      width: 1280, height: 720, discontinuity: false }, inferenceTimestampMs: time, completedAtMs: time + 5,
    inferenceDurationMs: 4, frameToResultMs: 5,
    hands: [leftUp, rightUp].map((palmUp, index) => {
      const label = index ? "Right" : "Left";
      const thumbSide = index ? -1 : 1;
      const points = [[0,0,0],[20,-16,2],[32,-33,4],[40,-48,6],[45,-60,8]];
      for (const [x,y,length] of [[27,-72,73],[9,-76,79],[-9,-73,74],[-27,-64,59]]) {
        points.push([x,y,0],[x,y-0.46*length,1],[x,y-0.79*length,4],[x,y-length,7]);
      }
      const worldLandmarks = points.map(([a,b,c]) => {
        const turn = palmUp ? -1 : 1;
        return { x: a * thumbSide * turn / 1000, y: (b*Math.cos(tilt)-c*turn*Math.sin(tilt))/1000,
          z: (b*Math.sin(tilt)+c*turn*Math.cos(tilt))/1000, visibility: 1 };
      });
      const landmarks = worldLandmarks.map(p => ({ ...p, x: (index ? 0.76 : 0.24) + p.x,
        y: 0.81 + p.y / aspect - (index ? 0 : lift) }));
      return { detectionIndex: index, worldLandmarks, landmarks,
        handedness: [{ categoryName: label, displayName: label, score: 0.97, index }] };
    }),
  };
}

for (const [leftUp, rightUp] of [[false,false],[true,false],[false,true],[true,true]]) {
  test(`unreferenced capture with left ${leftUp ? "up" : "down"} and right ${rightUp ? "up" : "down"}`, () => {
    const detector = createContactClassifier(config);
    const sampler = createFlatReference(aspect);
    for (let t = 50; t <= 650; t += 50) {
      const frame = hands(t,leftUp,rightUp);
      if (t % 100) frame.hands.reverse();
      const pair = detector.observe(frame,t+5);
      expect(sensorIssue(pair.left,t)).toBe(leftUp ? "palm facing up" : "Capture flat hands");
      expect(sensorIssue(pair.right,t)).toBe(rightUp ? "palm facing up" : "Capture flat hands");
      sampler.add(pair,t);
    }
    expect(Boolean(sampler.read())).toBe(!leftUp && !rightUp);
  });
}

test("a mutually opposing upside-down reference is incompatible", () => {
  expect(compatible(down)).toBe(true);
  expect(compatible(up)).toBe(false);
});

test("finger extension survives a rigid turnover and oblique views independently of facing", () => {
  for (const angle of [-0.6,0,0.6]) {
    for (const i of [0,1]) {
      const a = posture(hands(50,false,false,angle).hands[i],aspect)!;
      const b = posture(hands(50,true,true,angle).hands[i],aspect)!;
      expect(a.extended).toBe(4);
      expect(b.extended).toBe(4);
      expect(a.facing).toBeCloseTo(Math.cos(angle));
      expect(b.facing).toBeCloseTo(-Math.cos(angle));
      for (const [k,f] of a.fingers.entries()) {
        expect(f.reach).toBeCloseTo(b.fingers[k].reach);
        expect(f.forward).toBeCloseTo(b.fingers[k].forward);
        expect(f.pip+f.dip).toBeCloseTo(b.curls[k]);
      }
    }
  }
});

test("even a matching inverted reference cannot prime or stop a solve", () => {
  const detector = createContactClassifier(config);
  let timer = initialTimer();
  for (let t = 50; t <= 2600; t += 50) {
    const inverted = t <= 900 || (t >= 2000 && t < 2450);
    const frame = hands(t,inverted,inverted,0,t >= 1850 && t < 2000 ? 0.04 : 0);
    const pair = detector.observe(frame,t+5,inverted ? up : down);
    timer = camera(timer,pair,"standard",t,t+5,500,aspect);
    if (t <= 900) expect(timer.phase).toBe("idle");
    if (t === 1800) expect(timer.phase).toBe("armed");
    if (t >= 1900 && t < 2450) expect(timer.phase).toBe("running");
  }
  expect(timer.phase).toBe("stopped");
});

test("preview reflections leave orientation in source coordinates", () => {
  const frame = hands(50);
  for (const mirror of [true,false]) for (const flip of [true,false]) {
    for (const hand of frame.hands) {
      for (const point of hand.landmarks) {
        const displayed = orientPoint(point,mirror,flip);
        expect(orientPoint(displayed,mirror,flip).x).toBeCloseTo(point.x);
        expect(orientPoint(displayed,mirror,flip).y).toBeCloseTo(point.y);
      }
      expect(posture(hand,aspect)!.facing).toBeCloseTo(1);
    }
  }
});

test("unreliable world proportions use one aspect-corrected space throughout capture and return", () => {
  const detector = createContactClassifier(config);
  const sampler = createFlatReference(aspect);
  for (let t = 50; t <= 650; t += 50) {
    const frame = hands(t, false, false, 0.4);
    if (t === 50) frame.hands[0].worldLandmarks[12].y -= 0.06;
    const pair = detector.observe(frame,t+5);
    expect(pair.left.flat?.space).toBe("image");
    expect(pair.right.flat?.space).toBe("image");
    expect(pair.left.placement?.facing).toBeCloseTo(Math.cos(0.4));
    sampler.add(pair,t);
  }
  const reference = sampler.read()!;
  expect(compatible(reference)).toBe(true);
  const fresh = createContactClassifier(config);
  const returned = fresh.observe(hands(700,false,false,0.4),705,reference);
  expect(sensorIssue(returned.left,700)).toBe("");
  const inverted = fresh.observe(hands(750,true,true,0.4),755,reference);
  expect(sensorIssue(inverted.left,750)).toBe("palm facing up");
  expect(sensorIssue(inverted.right,750)).toBe("palm facing up");
});

test("Precision rest collection rejects palms up before recording any reference", () => {
  const collector = createCollector("rest", initialRegions, 1, 1280, 720, 1500);
  collector.push(hands(50, true, true));
  expect(collector.snapshot()).toMatchObject({ count: 0, failure: "Turn both palms down and repeat capture." });
});

test("one sensor reports orientation independently while the other hand is absent", () => {
  for (const side of ["left", "right"] as const) {
    for (const inverted of [false, true]) {
      const frame = hands(50, inverted, inverted);
      frame.hands.splice(side === "left" ? 1 : 0, 1);
      const pair = createContactClassifier(config).observe(frame, 55, down);
      expect(sensorIssue(pair[side], 50)).toBe(inverted ? "palm facing up" : "");
      expect(camera(initialTimer(), pair, "standard", 50, 55).phase).toBe("idle");
    }
  }
});

test("unreliable world plane requires a valid image pose and cannot replace a world reference", () => {
  const frame = hands(50);
  const hand = frame.hands[0];
  Object.assign(hand.worldLandmarks[17], { x: 0.026, y: -0.01 });
  const pose = posture(hand, aspect);
  expect(pose?.space).toBe("image");
  const pair = createContactClassifier(config).observe(frame,55,down);
  expect(sensorIssue(pair.left,50)).toBe("reference geometry unavailable");
  expect(sensorIssue(pair.right,50)).toBe("");
  hand.landmarks[8].x = NaN;
  expect(posture(hand,aspect)).toBeNull();
});
