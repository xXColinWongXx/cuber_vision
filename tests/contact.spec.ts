import { expect, test } from "@playwright/test";
import { createContactClassifier } from "../src/features/vision/contact";
import { calibrationObservation, contactProfile } from "./support/calibration-observations";

function setup(profile = contactProfile()) {
  const classifier = createContactClassifier(profile);
  let sequence = 0;
  function frame(time: number, lift = 0, x = 0, rightLift = 0, rightX = 0) {
    const observation = calibrationObservation(++sequence, time);
    observation.hands.forEach((hand, i) => hand.landmarks.forEach(point => {
      point.x += i ? rightX : x;
      point.y -= i ? rightLift : lift;
    }));
    if (sequence % 2) observation.hands.reverse();
    return classifier.observe(observation, time + 5);
  }
  return { classifier, frame };
}

test("independent dwell, noise, order changes and irregular confirmation timestamps", () => {
  const { frame } = setup();
  expect(frame(0).left.stable).toBe("unknown");
  expect(frame(39, 0.002).left.stable).toBe("unknown");
  expect(frame(107).left).toMatchObject({ stable: "contact", evidenceAtMs: 0, confirmedAtMs: 107 });
  expect(frame(150, 0.06).left).toMatchObject({ raw: "released", stable: "unknown" });
  expect(frame(197, 0.06).left).toMatchObject({ stable: "released", evidenceAtMs: 150, confirmedAtMs: 197 });
  expect(frame(240, 0.06, 0, 0.06).right.raw).toBe("released");
  const both = frame(295, 0.06, 0, 0.06);
  expect([both.left.stable, both.right.stable]).toEqual(["released", "released"]);
  expect(frame(335).left.stable).toBe("unknown");
  expect(frame(380, 0.06).left.stable).toBe("unknown");
});

test("stationary hover, halfway poses and distorted palms defeat occupancy-only decisions", () => {
  const { frame, classifier } = setup();
  frame(0, 0.06);
  expect(frame(100, 0.06).left.stable).toBe("released");
  for (const time of [160, 220, 280]) expect(frame(time, 0.03).left.raw).toBe("unknown");
  const bent = calibrationObservation(10, 350);
  bent.hands[0].landmarks[17].x += 0.04;
  expect(classifier.observe(bent, 360).left.raw).toBe("unknown");
});

test("rest hysteresis only applies after confirmation and cannot bridge ambiguity", () => {
  const { frame } = setup();
  expect(frame(0, 0.014).left.raw).toBe("unknown");
  frame(100);
  frame(200);
  expect(frame(300, 0.014).left.stable).toBe("contact");
  expect(frame(400, 0.025).left.stable).toBe("unknown");
  expect(frame(500, 0.014).left.raw).toBe("unknown");
});

test("overlap and excessive scatter disable only affected channels", () => {
  const profile = contactProfile();
  profile.references.hover.left = profile.references.rest.left;
  const { frame } = setup(profile);
  frame(0);
  const pair = frame(120);
  expect(pair.left.issue).toContain("overlap");
  expect(pair.left.stable).toBe("unknown");
  expect(pair.right.stable).toBe("contact");
  profile.references.hover.right.variance[2] = 0.001;
  expect(setup(profile).frame(0).right.issue).toContain("vary");
});

test("continuous exits require visible evidence, convergence and crossing lose assignment", () => {
  const { frame } = setup();
  frame(0);
  frame(100);
  for (const x of [0.05, 0.1, 0.15, 0.19, 0.21]) frame(100 + x * 1000, 0, x);
  expect(frame(370, 0, 0.22).left.stable).toBe("released");
  expect(frame(425, 0, 0.24, 0, -0.25).left.reason).toContain("Ambiguous");
  expect(frame(480, 0, 0.29, 0, -0.29).left.stable).toBe("unknown");
  expect(frame(540, 0, 0.52, 0, -0.52).left.stable).toBe("unknown");
  expect(frame(650, 0, 0.52, 0, -0.52).right.stable).toBe("contact");
});

test("outside without continuity, abrupt jumps and competing palms abstain", () => {
  const { frame } = setup();
  frame(0, 0, 0.25);
  expect(frame(100, 0, 0.25).left.raw).toBe("unknown");
  frame(200);
  frame(300);
  expect(frame(350, 0, 0.26).left.raw).toBe("unknown");
  const pair = frame(400, 0, 0, 0, -0.52);
  expect(pair.left.reason).toContain("Ambiguous");
  expect(pair.right.stable).toBe("unknown");
});

test("occlusion never releases and recovery requires new evidence", () => {
  const { frame, classifier } = setup();
  frame(0);
  frame(110);
  const one = calibrationObservation(3, 160);
  one.hands.shift();
  const result = classifier.observe(one, 170);
  expect(result.left.stable).toBe("unknown");
  expect(result.right.stable).toBe("contact");
  const none = calibrationObservation(4, 210);
  none.hands = [];
  expect(classifier.observe(none, 220).right.raw).toBe("unknown");
  for (const time of [250, 310, 365]) classifier.observe(calibrationObservation(time, time), time + 5);
  expect(classifier.read(370).left).toMatchObject({ stable: "contact", evidenceAtMs: 250, confirmedAtMs: 365 });
});

test("dropped frames, stale results, discontinuities and obsolete sessions cannot confirm", () => {
  const { frame, classifier } = setup();
  frame(0);
  expect(frame(180).left.stable).toBe("unknown");
  expect(frame(290).left.stable).toBe("contact");
  expect(classifier.read(491).left).toMatchObject({ fresh: false, stable: "unknown" });
  expect(classifier.observe(calibrationObservation(4, 320), 550).left.fresh).toBe(false);
  const next = calibrationObservation(1, 560);
  next.sessionId = 2;
  classifier.observe(next, 570);
  expect(classifier.observe(calibrationObservation(5, 675), 680).left.observedAtMs).toBe(560);
  const jump = calibrationObservation(2, 690);
  jump.sessionId = 2;
  jump.frame.discontinuity = true;
  expect(classifier.observe(jump, 700).left.fresh).toBe(false);
});

test("duplicate sequences, clock reversal and source size changes break or ignore invalid evidence", () => {
  const { classifier, frame } = setup();
  frame(100);
  expect(classifier.observe(calibrationObservation(1, 210), 215).left.observedAtMs).toBe(100);
  expect(classifier.observe(calibrationObservation(2, 90), 220).left.fresh).toBe(false);
  const resized = calibrationObservation(3, 250);
  resized.frame.width = 1280;
  expect(classifier.observe(resized, 260).left.fresh).toBe(false);
  expect(classifier.observe(calibrationObservation(4, 330), 340).left.stable).toBe("unknown");
});

test("gradual lift cannot coast on rest through the decision boundary", () => {
  const { frame } = setup();
  frame(0);
  frame(110);
  expect(frame(160, 0.01).left.stable).toBe("contact");
  expect(frame(230, 0.03).left.raw).toBe("unknown");
  expect(frame(310, 0.05).left.raw).toBe("released");
  expect(frame(370, 0.06).left).toMatchObject({ stable: "released", evidenceAtMs: 310, confirmedAtMs: 370 });
});
