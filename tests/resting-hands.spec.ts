import { expect, test } from "@playwright/test";
import { compatible, createFlatReference } from "../src/features/calibration/flat-reference";
import { initialRegions } from "../src/features/calibration/geometry";
import { createContactClassifier } from "../src/features/vision/contact";
import { placementIssue, sensorIssue, type Reference } from "../src/features/vision/placement";
import { camera, initialTimer } from "../src/features/timer/engine";
import { calibrationObservation, contactProfile, flatReference } from "./support/calibration-observations";

const standard = { regions: initialRegions, camera: { width: 640, height: 480 }, sensitivity: "balanced" as const };

function resting(time: number, width: number, height: number, tilt: number, bend: number, spread: number) {
  const frame = calibrationObservation(time, time);
  Object.assign(frame.frame, { width, height });
  frame.hands.forEach((hand, side) => {
    const scale = side ? 0.85 : 1.1;
    const sign = side ? -1 : 1;
    const joints = [[0, 0, 0], [-24, -20, 3], [-38, -35, 4], [-46, -52, 3], [-50, -66, 1]];
    for (const [index, x, y, proximal, middle, distal] of [
      [0,-28,-77,39,23,16], [1,-9,-81,43,26,17], [2,10,-76,39,25,16], [3,28,-67,31,18,15],
    ]) {
      joints.push([x, y, 0]);
      for (const [j, length] of [proximal, middle, distal].entries()) {
        const [a,b,c] = joints.at(-1)!;
        const angle = bend + j * 0.08;
        const yaw = spread * (index - 1.5);
        joints.push([a + length * Math.sin(yaw) * Math.cos(angle), b - length * Math.cos(yaw) * Math.cos(angle), c + length * Math.sin(angle)]);
      }
    }
    joints.forEach(([a,b,c], i) => {
      const x = sign * a * scale / 1000;
      const y = (b * Math.cos(tilt) - c * Math.sin(tilt)) * scale / 1000;
      const z = (b * Math.sin(tilt) + c * Math.cos(tilt)) * scale / 1000;
      Object.assign(hand.worldLandmarks[i], { x, y, z });
      const projection = 0.85 / (0.65 + z);
      Object.assign(hand.landmarks[i], { x: (side ? 0.76 : 0.24) + x * projection, y: 0.81 + y * projection * width / height, z });
    });
  });
  return frame;
}

for (const [width, height, tilt, spread] of [[640,480,0,0],[1280,720,0.58,0.08],[720,960,-0.32,0.02]]) {
  test(`resting reference and varied reproduction at ${width}x${height}`, () => {
    const classifier = createContactClassifier({ ...standard, camera: { width, height } });
    const sampler = createFlatReference();
    for (let t = 50; t <= 600; t += 50) {
      const frame = resting(t, width, height, tilt, 0.06 + Math.sin(t) * 0.02, spread);
      if (t % 100) frame.hands.reverse();
      sampler.add(classifier.observe(frame, t + 5), t);
    }
    const reference: Reference = JSON.parse(JSON.stringify(sampler.read()));
    expect(compatible(reference)).toBe(true);
    expect(reference.left.shape?.depth[0]).toBeLessThan(0);
    expect(reference.right.shape?.depth[0]).toBeGreaterThan(0);
    const before = JSON.stringify(reference);
    let timer = initialTimer();
    for (let t = 650; t <= 1850; t += 50) {
      const frame = resting(t, width, height, tilt + 0.09, 0.13, spread);
      frame.hands[0].worldLandmarks[4].x += 0.012;
      const pair = classifier.observe(frame, t + 5, reference);
      expect(placementIssue(pair, t, t + 5)).toBe("");
      timer = camera(timer, pair, "standard", t, t + 5, 500, height / width);
    }
    expect(timer.phase).toBe("armed");
    const changed = classifier.observe(resting(1900, width, height, tilt, 0.56, spread), 1905, reference);
    expect(sensorIssue(changed.left, 1900)).toBe("finger depth differs from rest");
    expect(JSON.stringify(reference)).toBe(before);
    reference.left.shape!.tolerance[0] = 0;
    expect(compatible(reference)).toBe(false);
  });
}

test("straight finger depth is distinct from joint curl and missing hands are independent", () => {
  const classifier = createContactClassifier(standard);
  const frame = resting(50, 640, 480, 0.3, 0.56, 0);
  frame.hands.pop();
  const pair = classifier.observe(frame, 55, flatReference);
  expect(pair.left.placement!.fingers!.every(f => Math.abs(f.depth) > 0.55 && f.extended)).toBe(true);
  expect(sensorIssue(pair.left, 50)).toBe("");
  expect(placementIssue(pair, 50, 55)).toContain("right");
});

test("two edge-on palms cannot set the reference even with opposite normals", () => {
  const sample = createFlatReference();
  const classifier = createContactClassifier(standard);
  for (let t = 50; t < 1000; t += 50) {
    const frame = resting(t, 640, 480, 1.4, 0, 0);
    expect(sample.add(classifier.observe(frame, t + 5), t)).toBe(false);
  }
  expect(sample.status().reason).toContain("Flatten");
});

test("two-axis expansion requires confirmation and return to resting scale", () => {
  const classifier = createContactClassifier(standard);
  let timer = initialTimer();
  function step(t: number, scale: number, height = scale) {
    const frame = calibrationObservation(t, t);
    for (const point of frame.hands[0].landmarks) {
      point.x = 0.2404 + (point.x - 0.2404) * scale;
      point.y = 0.712 + (point.y - 0.712) * height;
    }
    const pair = classifier.observe(frame,t+5,flatReference);
    timer = camera(timer,pair,"standard",t,t+5,500,0.75);
    return timer.phase;
  }
  for (let t = 50; t <= 1000; t += 50) step(t,1);
  expect(step(1050,1.15,1)).toBe("armed");
  expect(step(1100,1.15)).toBe("armed");
  expect(step(1150,1)).toBe("armed");
  expect(step(1200,1.15)).toBe("armed");
  expect(step(1250,1.15)).toBe("running");
  expect(timer.start?.evidence).toBe(1200);
  expect(step(1300,1.15)).toBe("running");
  expect(step(1350,1.15)).toBe("running");
  expect(step(1400,1)).toBe("running");
  expect(step(1450,1)).toBe("stopped");
  expect(timer.stop?.evidence).toBe(1400);
});

test("Precision rejects a stationary hover after tracking loss", () => {
  const classifier = createContactClassifier(contactProfile());
  let timer = initialTimer();
  for (let t = 50; t <= 1600; t += 50) {
    const frame = calibrationObservation(t,t,t >= 1000 && t < 1450 ? 0.06 : 0);
    if (t === 1050) frame.hands.length = 0;
    timer = camera(timer,classifier.observe(frame,t+5,flatReference),"precision",t,t+5,500,0.75);
    if (t >= 1000 && t < 1450) expect(timer.phase).toBe("running");
  }
  expect(timer.phase).toBe("stopped");
});

test("the configured palm area applies during capture and priming", () => {
  for (const placement of [0.8, 0.9, 0.95]) {
    const classifier = createContactClassifier({ ...standard, placement });
    const sampler = createFlatReference(0.75);
    let timer = initialTimer();
    for (let time = 50; time <= 1800; time += 50) {
      const frame = resting(time, 640, 480, 0, 0.05, 0);
      for (const point of frame.hands[0].landmarks) point.x += 0.142;
      const pair = classifier.observe(frame, time + 5, sampler.read());
      expect(pair.left.feature!.area).toBeGreaterThan(0.8);
      expect(pair.left.feature!.area).toBeLessThan(0.9);
      if (!sampler.read()) sampler.add(pair, time);
      timer = camera(timer, pair, "standard", time, time + 5, 500, 0.75);
    }
    expect(Boolean(sampler.read())).toBe(placement === 0.8);
    expect(timer.phase).toBe(placement === 0.8 ? "armed" : "idle");
  }
});

test("slow drift cannot establish a reference and a steady retry can", () => {
  const classifier = createContactClassifier(standard);
  const sampler = createFlatReference(0.75);
  for (let t = 40; t <= 1800; t += 40) {
    const frame = resting(t, 640, 480, 0, 0.04, 0);
    for (const p of frame.hands[0].landmarks) p.x += Math.min(1000, t) * 0.000035;
    sampler.add(classifier.observe(frame, t + 4), t);
    if (t < 1000) expect(sampler.read()).toBeUndefined();
  }
  expect(sampler.read()?.left.shape?.version).toBe(2);
});

test("a mismatched hand cannot generate an armed departure", () => {
  const classifier = createContactClassifier(standard);
  let timer = initialTimer();
  for (let t = 50; t <= 1000; t += 50) {
    const pair = classifier.observe(calibrationObservation(t, t), t + 5, flatReference);
    timer = camera(timer, pair, "standard", t, t + 5, 500, 0.75);
  }
  expect(timer.phase).toBe("armed");
  const swapped = calibrationObservation(1050, 1050, 0.04);
  swapped.hands.reverse();
  for (const hand of swapped.hands) for (const p of hand.landmarks) p.x = 1 - p.x;
  timer = camera(timer, classifier.observe(swapped, 1055, flatReference), "standard", 1050, 1055, 500, 0.75);
  expect(timer.phase).toBe("idle");
  expect(timer.start).toBeNull();
});
