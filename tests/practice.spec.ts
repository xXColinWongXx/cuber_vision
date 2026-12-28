import { test, expect } from "@playwright/test";
import { createPractice, effective, type Penalty } from "../src/features/solves/practice";
import { statistics } from "../src/features/solves/statistics";
import { createTimerSession } from "../src/features/timer/session";
import { initialRegions } from "../src/features/calibration/geometry";
import { createContactClassifier } from "../src/features/vision/contact";
import { calibrationObservation, flatReference } from "./support/calibration-observations";

function records(...times: (number | null)[]) {
  return times.map(rawMs => ({ rawMs, penalty: (rawMs === null ? "DNF" : "none") as Penalty }));
}

test("finite results, penalties, DNF ranking, Mo3 and trimmed Ao5", () => {
  const rows = records(1000, 2000, 4000, 5000, null);
  rows[0].penalty = "+2";
  const stats = statistics(rows);
  expect(stats).toMatchObject({ count: 5, valid: 4, dnfs: 1, latest: null, mean: 3500, best: 2000, worst: 5000 });
  expect(stats.dnfRate).toBeCloseTo(0.2);
  expect(stats.deviation).toBeCloseTo(Math.sqrt(1250000));
  expect(stats.averages[0]).toMatchObject({ current: null, best: 3000 });
  expect(stats.averages[1]).toMatchObject({ current: 4000, best: 4000, record: false });
  rows[0].penalty = "DNF";
  expect(statistics(rows).averages[1].current).toBeNull();
  expect(statistics([]).latest).toBeUndefined();
  const only = statistics(records(null, null, null, null, null));
  expect(only).toMatchObject({ best: null, worst: undefined, mean: undefined, deviation: undefined, dnfRate: 1 });
  expect(only.averages[1].best).toBeNull();
  expect(only.averages[2].current).toBeUndefined();
});

for (const [size, trim] of [[3, 0], [5, 1], [12, 1], [50, 3], [100, 5]]) {
  test("rolling size " + size + " trims " + trim + " at each end and compares earlier windows", () => {
    const rows = records(...Array(size).fill(1200));
    const window = () => statistics(rows).averages.find(a => a.size === size)!;
    expect(window().record).toBe(false);
    rows.push(...records(1200));
    expect(window().record).toBe(false);
    for (let i = 0; i < trim; i++) rows.push(...records(null));
    expect(window().current).toBe(1200);
    rows.push(...records(null));
    expect(window()).toMatchObject({ current: null, best: 1200 });
    const descending = statistics(records(...Array.from({ length: size + 1 }, (_, i) => 2000 - i * 10)));
    expect(descending.averages.find(a => a.size === size)).toMatchObject({ best: 2000 - (size + 1) * 5, record: true });
    if (size === 12) expect(descending.records).toEqual(["single", "Ao5", "Ao12"]);
  });
}

test("one generation in flight, stale results discarded and failure retryable", async () => {
  const pending: ((text: string) => void)[] = [];
  const calls: string[] = [];
  const practice = createPractice(puzzle => new Promise(resolve => { calls.push(puzzle); pending.push(resolve); }));
  const first = practice.prepare();
  practice.puzzle("444");
  practice.puzzle("clock");
  expect(practice.begin()).toBe(false);
  pending.shift()!("old");
  await first;
  expect(calls).toEqual(["333", "clock"]);
  expect(practice.snapshot().current).toBeNull();
  pending.shift()!("");
  await Promise.resolve();
  expect(practice.snapshot().error).toBe(true);
  practice.next();
  pending.shift()!("UR3+");
  await Promise.resolve();
  expect(practice.snapshot().current).toEqual({ puzzle: "clock", text: "UR3+" });
});

async function setup() {
  let sequence = 0;
  const practice = createPractice(async puzzle => puzzle + "-" + ++sequence);
  await practice.prepare();
  await Promise.resolve();
  const timer = createTimerSession(() => 0, practice);
  timer.select("keyboard");
  return { practice, timer, solves: () => practice.snapshot().active.solves };
}

test("attempt locks identity, advances once, supports session isolation, edits, removal and restoration", async () => {
  const { timer, practice, solves } = await setup();
  const first = practice.snapshot().active.id;
  for (const t of [100, 5100]) {
    timer.key("down", t);
    practice.puzzle("222");
    practice.next();
    practice.deleteSession();
    practice.create("wrong");
    timer.key("up", t + 500);
    timer.key("down", t + (t === 100 ? 2500 : 1500));
    timer.key("up", t + 3000);
    practice.finish(timer.snapshot().timer, null);
    await Promise.resolve();
  }
  expect(solves().map(s => s.scramble)).toEqual(["333-1", "333-2"]);
  expect(solves()[0]).toMatchObject({ sessionId: first, method: "keyboard", rawMs: 2000, inspectionMs: null });
  expect(statistics(solves()).records).toEqual(["single"]);
  const id = solves()[1].id;
  practice.penalize(id, "+2");
  expect(effective(solves()[1])).toBe(3000);
  expect(statistics(solves()).records).toEqual([]);
  practice.penalize(id, "DNF");
  expect(statistics(solves()).valid).toBe(1);
  practice.penalize(id, "none");
  practice.remove(id);
  expect(statistics(solves()).best).toBe(2000);
  practice.restore();
  practice.restore();
  expect(statistics(solves()).best).toBe(1000);
  practice.previous();
  expect(practice.snapshot().current?.text).toBe("333-2");
  practice.create("Final");
  practice.rename("Warm up");
  expect(practice.snapshot().active.name).toBe("Warm up");
  practice.deleteSession();
  practice.puzzle("sq1");
  expect(solves()).toHaveLength(0);
  practice.select(first);
  expect(solves()).toHaveLength(2);
  practice.deleteSession();
  practice.deleteSession();
  expect(practice.snapshot().sessions).toHaveLength(1);
});

for (const [elapsed, penalty] of [[14999, "none"], [15000, "+2"], [16999, "+2"], [17000, "DNF"]] as const) {
  test("keyboard inspection at " + elapsed, async () => {
    const { timer, practice, solves } = await setup();
    const cues: number[] = [];
    timer.warnings(cue => cues.push(cue));
    timer.inspectionMode("manual");
    timer.key("down", 100);
    timer.key("up", 110);
    expect(practice.snapshot().locked).toBe(true);
    for (const t of [7999, 8000, 8100, 12000, 13000]) timer.tick(t + 100);
    expect(cues).toEqual([8, 12]);
    timer.key("down", 14000);
    timer.key("up", elapsed + 100);
    if (elapsed < 17000) timer.key("down", elapsed + 2100);
    expect(solves()).toHaveLength(1);
    expect(solves()[0]).toMatchObject({ inspectionMs: elapsed, penalty, rawMs: elapsed === 17000 ? null : 2000 });
  });
}

test("inspection cancellation and interruption discard attempts, timeout saves exactly one DNF", async () => {
  const { timer, practice, solves } = await setup();
  timer.inspectionMode("manual");
  timer.inspect(1);
  timer.reset();
  timer.inspect(2);
  timer.invalidate("hidden");
  expect(practice.snapshot().locked).toBe(false);
  expect(solves()).toHaveLength(0);
  timer.reset();
  timer.inspect(3);
  timer.tick(17003);
  timer.tick(18000);
  expect(solves()).toHaveLength(1);
  expect(solves()[0]).toMatchObject({ source: "inspection timeout", rawMs: null, penalty: "DNF" });
});

for (const boundary of [15000, 17000]) test("hands-free inspection honors delayed evidence across " + boundary, async () => {
  const { timer, solves } = await setup();
  timer.select("camera");
  timer.inspectionMode("hands-free");
  const detector = createContactClassifier({ regions: initialRegions, camera: { width: 640, height: 480, deviceId: "test", facingMode: "" }, sensitivity: "balanced" });
  let t = 0;
  function step(shift = 0) {
    t += 50;
    const frame = calibrationObservation(t, t, shift);
    timer.observe(detector.observe(frame, t + 5, flatReference), t, t + 5, 0.75);
  }
  while (t < 2000) step();
  step(0.03);
  expect(timer.snapshot().inspection).toBe(t);
  expect(timer.snapshot().timer.phase).toBe("idle");
  const target = t + boundary;
  for (let i = 0; i < 10; i++) step(0.15);
  while (t < target - 100) step();
  expect(timer.snapshot().timer.phase).toBe("armed");
  step(0.009);
  timer.tick(target + 5);
  step(0.03);
  expect(timer.snapshot().timer.start).toEqual({ evidence: target - 50, confirmed: target });
  for (let i = 0; i < 10; i++) step();
  expect(solves()).toHaveLength(1);
  expect(solves()[0]).toMatchObject({ method: "camera", detection: "standard", inspectionMs: boundary - 50, penalty: boundary === 15000 ? "none" : "+2" });
});

test("explicit camera inspection discards lost tracking and expires on a fresh deadline frame", async () => {
  const { timer, practice, solves } = await setup();
  timer.select("camera");
  timer.inspectionMode("manual");
  const detector = createContactClassifier({ regions: initialRegions, camera: { width: 640, height: 480 }, sensitivity: "balanced" });
  function step(t: number) {
    timer.observe(detector.observe(calibrationObservation(t, t), t + 5, flatReference), t, t + 5, 0.75);
  }
  step(50);
  expect(timer.snapshot().timer.phase).toBe("idle");
  timer.inspect(50);
  for (let t = 100; t <= 2000; t += 50) step(t);
  expect(timer.snapshot().inspection).toBe(50);
  expect(timer.snapshot().timer.phase).toBe("armed");
  expect(practice.snapshot().locked).toBe(true);
  timer.cameraLost("Tracking stopped");
  expect(practice.snapshot().locked).toBe(false);
  expect(solves()).toHaveLength(0);
  timer.reset();
  detector.reset();
  step(2050);
  timer.inspect(2050);
  for (let t = 2100; t <= 19050; t += 50) step(t);
  expect(solves()).toHaveLength(1);
  expect(solves()[0]).toMatchObject({ penalty: "DNF", method: "camera", rawMs: null });
});

async function cameraPractice(practice = createPractice(async () => "R U")) {
  const solves = () => practice.snapshot().active.solves;
  await practice.prepare();
  let time = 0;
  const timer = createTimerSession(() => time, practice);
  const detector = createContactClassifier({ regions: initialRegions, camera: { width: 640, height: 480 }, sensitivity: "balanced" });
  function frames(count: number, shift = 0) {
    for (let i = 0; i < count; i++) {
      time += 50;
      const observation = calibrationObservation(time, time, shift);
      timer.observe(detector.observe(observation, time + 5, flatReference), time, time + 5, 0.75);
      timer.tick(time + 5);
    }
    return timer.snapshot();
  }
  return { timer, solves, frames };
}

test("fresh stable frames after keyboard mode start a full camera hold without a forced release", async () => {
  const { frames, timer } = await cameraPractice();
  timer.select("keyboard");
  frames(30);
  timer.select("camera");
  expect(frames(1).timer.phase).toBe("priming");
  expect(frames(19).timer.phase).toBe("priming");
  expect(frames(1).timer.phase).toBe("armed");
  expect(frames(1, 0.03).timer.phase).toBe("running");
});

test("a small inspection reach held inside the regions cannot arm or start the solve", async () => {
  const { frames, timer, solves } = await cameraPractice();
  timer.inspectionMode("hands-free");
  expect(frames(30).timer.phase).toBe("armed");
  const first = frames(2, 0.012);
  expect(first.inspection).toBe(1550);
  expect(frames(35, 0.012).timer.phase).toBe("idle");
  expect(frames(12).timer.phase).toBe("priming");
  expect(frames(20).timer.phase).toBe("armed");
  expect(timer.snapshot().inspection).toBe(first.inspection);
  expect(frames(2, 0.012).timer.phase).toBe("running");
  expect(frames(2).timer.phase).toBe("stopped");
  expect(solves()).toHaveLength(1);
});

test("camera waits for the current scramble and preserves its baseline across next generation", async () => {
  const pending: ((text: string) => void)[] = [];
  const practice = createPractice(() => new Promise(resolve => pending.push(resolve)));
  const initial = practice.prepare();
  const { frames, timer, solves } = await cameraPractice(practice);
  expect(frames(32).timer.phase).toBe("idle");
  expect(timer.diagnostics().rejected).toBe("Waiting for scramble");
  pending.shift()!("R U");
  await initial;
  expect(frames(1).timer.phase).toBe("priming");
  const id = timer.diagnostics().attempt;
  expect(id).toBeTruthy();
  expect(frames(20).timer.phase).toBe("armed");
  const base = timer.diagnostics().motion?.left.base;
  pending.shift()!("F D");
  await Promise.resolve();
  expect(frames(3).timer.phase).toBe("armed");
  expect(timer.diagnostics().motion?.left.base).toBe(base);
  expect(frames(1, 0.03).timer.phase).toBe("running");
  expect(frames(40).timer.phase).toBe("stopped");
  expect(solves()).toHaveLength(1);
  expect(solves()[0]).toMatchObject({ id, scramble: "R U", inspectionMs: null });
  expect(practice.snapshot().current?.text).toBe("F D");
  expect(timer.diagnostics().attempt).toBeUndefined();
});

for (const elapsed of [250, 600]) test("focus loss discards only the incomplete hold at " + elapsed, async () => {
  const { timer, practice, solves } = await setup();
  const scramble = practice.snapshot().current;
  timer.releaseKeyboard();
  timer.key("down", 100);
  timer.tick(100 + elapsed);
  expect(timer.snapshot().timer.phase).toBe(elapsed < 500 ? "priming" : "armed");
  timer.releaseKeyboard();
  timer.releaseKeyboard();
  expect(timer.key("down", 800, true)).toBe(false);
  expect(timer.key("up", 810)).toBe(false);
  expect(timer.snapshot().timer).toMatchObject({ phase: "idle", blocked: false, reason: "" });
  expect(practice.snapshot().locked).toBe(false);
  expect(practice.snapshot().current).toEqual(scramble);
  timer.key("down", 900);
  timer.key("up", 1400);
  const start = timer.snapshot().timer.start;
  timer.releaseKeyboard();
  timer.tick(63000);
  timer.releaseKeyboard();
  expect(timer.snapshot().timer.start).toBe(start);
  expect(timer.snapshot().timer.phase).toBe("running");
  expect(timer.key("down", 64000, true)).toBe(false);
  timer.key("down", 64500);
  const next = practice.snapshot().current;
  timer.releaseKeyboard();
  timer.releaseKeyboard();
  timer.key("up", 64600);
  expect(practice.snapshot().current).toEqual(next);
  expect(solves()).toHaveLength(1);
  expect(solves()[0]).toMatchObject({ rawMs: 63100, penalty: "none", scramble: scramble!.text });
  timer.key("down", 64700);
  expect(timer.snapshot().timer.phase).toBe("priming");
});

test("inspection retains the attempt and clock across disarming, focus and timeout", async () => {
  const { timer, practice, solves } = await setup();
  timer.inspectionMode("manual");
  timer.key("down", 100);
  timer.releaseKeyboard();
  const id = practice.attemptId();
  timer.key("down", 500);
  timer.releaseKeyboard();
  timer.key("up", 1100);
  timer.key("down", 1500);
  timer.tick(2100);
  timer.releaseKeyboard();
  expect(timer.snapshot()).toMatchObject({ inspection: 100, timer: { phase: "idle" } });
  expect(practice.attemptId()).toBe(id);
  timer.tick(15000);
  timer.key("down", 15100);
  timer.key("up", 15700);
  timer.releaseKeyboard();
  timer.key("down", 20100);
  expect(solves()[0]).toMatchObject({ id, inspectionMs: 15600, penalty: "+2", rawMs: 4400 });
  timer.releaseKeyboard();
  timer.key("down", 21000);
  timer.releaseKeyboard();
  timer.tick(41000);
  timer.tick(42000);
  expect(solves()).toHaveLength(2);
  expect(solves()[1]).toMatchObject({ penalty: "DNF", rawMs: null });
});

test("genuine keyboard interruption resets without switching modes or retaining stale input", async () => {
  const { timer, practice, solves } = await setup();
  timer.key("down", 10);
  timer.key("up", 510);
  timer.key("down", 1000);
  timer.key("up", 1100);
  timer.key("down", 1200);
  timer.invalidate("Attempt unavailable");
  expect(timer.snapshot().timer.phase).toBe("interrupted");
  expect(timer.key("down", 1300)).toBe(false);
  timer.reset();
  expect(timer.snapshot().timer).toMatchObject({ phase: "idle", reason: "", method: "keyboard", blocked: false, start: null });
  expect(practice.snapshot().locked).toBe(false);
  timer.key("up", 1700);
  timer.key("down", 1800);
  timer.key("up", 2300);
  expect(timer.snapshot().timer.phase).toBe("running");
  timer.reset();
  expect(solves()).toHaveLength(1);
  expect(solves()[0].rawMs).toBe(490);
});

test("persisted inspection milliseconds stay on the correct side of each penalty boundary", async () => {
  for (const elapsed of [14999.9, 16999.9]) {
    const { timer, solves } = await setup();
    timer.inspectionMode("manual");
    timer.inspect(10);
    timer.key("down", elapsed - 500);
    timer.key("up", elapsed + 10);
    timer.key("down", elapsed + 1010);
    expect(solves()[0].inspectionMs).toBe(Math.floor(elapsed));
    expect(solves()[0].inspectionPenalty).toBe(elapsed < 15000 ? "none" : "+2");
  }
});

test("trimmed results handle ties, adjusted durations and the DNF allowance", () => {
  const rows = records(4000, 7000, 4000, 5000, 5000, 6000, 4000, 6000, 7000, 5000, 3000, null);
  rows[0].penalty = "+2";
  const stats = statistics(rows);
  expect(stats.averages[2].current).toBe(5500);
  expect(stats.averages[1].current).toBe(6000);
  expect(stats.mean).toBeCloseTo(58000 / 11);
  rows[1].penalty = "DNF";
  expect(statistics(rows).averages[2].current).toBeNull();
});
