import { degrees, posture, type Placement, type Flat, type Reference } from "./placement";
import { coherentStep, createVirtualSensor, type Feature, virtualLimits, type VirtualSetup } from "./virtual-sensor";
import { palmArea } from "./palm-area";
import { validRegions, type Point, distance, occupancy, palmGeometry, sensors, type Palm, type Sensor } from "../calibration/geometry";
import type { CalibrationProfile } from "../calibration/profile";
import type { FeatureSummary } from "../calibration/sampling";
import type { HandObservation } from "./hand-observation";

export const contactDefaults = {
  positionFloor: 0.06, scaleFloor: 0.04, directionFloor: 0.08,
  maxScatter: 0.15, separation: 4, enter: 2, hold: 2.5, margin: 1,
  overlap: 0.6, departure: 0.5, maxStep: 1.5, maxRestSpeed: 3,
  contactMs: 100, releaseMs: 40, gapMs: 150, ageMs: 200,
};

type State = "active" | "contact" | "released" | "unknown";
type Metrics = { x: number; y: number; width: number; angle: number; overlap: number; speed: number | null; inside: boolean; polygon?: Point[]; rest?: number; hover?: number };
export type ContactObservation = {
  restMatch?: boolean;
  handednessScore?: number; detectedLabel?: string; fallback?: string;
  candidates?: { id: number; area: number; inside: boolean }[];
  placement?: Placement; flat?: Flat;
  feature?: Feature;
  phase?: string;
  motion?: NonNullable<ReturnType<ReturnType<typeof createVirtualSensor>["evaluate"]>>["motion"];
  mode: "standard" | "precision"; sensor: Sensor; raw: State; stable: State; reason: string; observedAtMs: number | null;
  evidenceAtMs: number | null; confirmedAtMs: number | null; fresh: boolean;
  separation: number | null; issue: string | null; metrics: Metrics | null;
};

export function compareReferences(rest: FeatureSummary, hover: FeatureSummary, aspect: number, limits = contactDefaults) {
  const width = rest.mean[2];
  const floors = [width * limits.positionFloor, width * limits.positionFloor / aspect, width * limits.scaleFloor, rest.mean[3] * limits.scaleFloor, limits.directionFloor, limits.directionFloor];
  const scales = floors.map((floor, i) => Math.max(floor, Math.sqrt(rest.variance[i]), Math.sqrt(hover.variance[i])));
  function difference(values: number[], reference: FeatureSummary) {
    let maximum = 0, index = 0;
    for (let i = 0; i < scales.length; i++) {
      const delta = Math.abs(values[i] - reference.mean[i]) / scales[i];
      if (delta > maximum) { maximum = delta; index = i; }
    }
    return { score: maximum, feature: ["horizontal position", "vertical position", "width", "length", "orientation", "orientation"][index] };
  }
  const separation = difference(rest.mean, hover).score;
  const variable = [rest, hover].some(({ mean, variance }) =>
    Math.max(Math.sqrt(variance[0] + variance[1] * aspect ** 2) / mean[2], Math.sqrt(variance[2]) / mean[2], Math.sqrt(variance[3]) / mean[3], Math.sqrt(variance[4] + variance[5])) > limits.maxScatter);
  const issue = variable ? "Reference poses vary too much. Repeat with steady hands."
    : separation < limits.separation ? "Rest and hover overlap. Try a more oblique camera angle and recalibrate." : null;
  return { difference, separation, issue };
}

export function createContactClassifier(profile: CalibrationProfile | VirtualSetup, precision = contactDefaults) {
  const { width, height } = profile.camera;
  const aspect = height / width;
  const standard = "sensitivity" in profile ? profile : null;
  const limits = standard ? { ...precision, ...virtualLimits } : precision;
  const references = "references" in profile ? profile.references : null;
  let gap = false;
  let useImage = false;
  let session = -1, sequence = -1, time = -Infinity, media = -Infinity;

  function channel(sensor: Sensor) {
    const rest = references?.rest[sensor], hover = references?.hover[sensor];
    const quality = rest && hover ? compareReferences(rest, hover, aspect, limits) : null;
    const virtual = standard && createVirtualSensor(standard, aspect);
    const empty: ContactObservation = {
      phase: virtual ? "unknown" : undefined, mode: virtual ? "standard" : "precision", sensor, raw: "unknown", stable: "unknown",
      reason: "No observation", fresh: false, observedAtMs: null, evidenceAtMs: null, confirmedAtMs: null,
      separation: quality?.separation ?? null, issue: quality?.issue ?? null, metrics: null,
    };
    let result = empty;
    let prior: Palm | null = null;
    let anchored = false;
    function reset(reason = "No observation") { prior = null; anchored = false; virtual?.reset(); result = { ...empty, reason }; }
    function evaluate(palm: Palm | null, dt: number, missing: string) {
      const previous = prior;
      prior = palm;
      if (!palm) { anchored = false; virtual?.reset(); }
      const hull = palm && palmArea(palm.anchors, profile.regions[sensor]);
      const feature = palm && hull ? { ...palm.center, width: palm.width, length: palm.length, angle: palm.angle, area: hull.fraction, reacquired: !previous, step: coherentStep(previous, palm, aspect) } : undefined;
      function record(raw: State, reason: string, metrics: Metrics | null = null) {
        const since = raw === "unknown" ? null : raw === result.raw ? result.evidenceAtMs : time;
        const dwell = raw === "released" ? limits.releaseMs : limits.contactMs;
        const confirmed = since !== null && time - since >= dwell ? result.confirmedAtMs ?? time : null;
        if (since !== null && confirmed === null) {
          const pending = gap ? "Tracking gap restarted dwell" : "Awaiting confirmation";
          reason = pending + " · " + reason;
        }
        result = { ...empty, feature, raw, stable: confirmed === null ? "unknown" : raw, reason, fresh: true, observedAtMs: time, evidenceAtMs: since, confirmedAtMs: confirmed, metrics };
      }
      if (!palm) return record("unknown", missing);
      const { inside, overlap } = occupancy(palm, profile.regions[sensor]);
      const speed = previous ? distance(palm.center, previous.center, aspect) * 1000 / dt / (rest?.mean[2] ?? previous.width) : null;
      const metrics: Metrics = { ...palm.center, width: palm.width, angle: palm.angle, inside, overlap, speed };
      if (virtual) {
        if (!hull || !feature) { reset("Degenerate palm polygon"); return; }
        metrics.polygon = hull.polygon;
        metrics.overlap = hull.fraction;
        const decision = virtual.evaluate(feature, time)!;
        result = { ...empty, ...decision, feature, metrics, observedAtMs: time, fresh: true };
        if (gap) result.reason = "Tracking gap · " + decision.reason;
        return;
      }
      if (!rest || !hover || !quality) return record("unknown", "Missing references");
      const origin = { x: rest.mean[0], y: rest.mean[1] };
      const values = [palm.center.x, palm.center.y, palm.width, palm.length, Math.cos(palm.angle), Math.sin(palm.angle)];
      const resting = quality.difference(values, rest);
      const a = metrics.rest = resting.score, b = metrics.hover = quality.difference(values, hover).score;
      if (quality.issue) return record("unknown", quality.issue, metrics);
      if (!inside && overlap === 0 && anchored && previous && distance(palm.center, origin, aspect) >= limits.departure * rest.mean[2])
        return record("released", "Tracked exit", metrics);
      if (!inside || overlap < limits.overlap) return record("unknown", "Partial overlap", metrics);
      anchored = true;
      const matches = (score: number, other: number, state: State) =>
        score <= (result.stable === state ? limits.hold : limits.enter) && other - score >= limits.margin;
      if (matches(b, a, "released")) return record("released", "Hover match", metrics);
      if (!matches(a, b, "contact")) return record("unknown", a > limits.enter ? "Rest mismatch: " + resting.feature : "Rest and hover too close", metrics);
      if (speed !== null && speed > limits.maxRestSpeed) record("unknown", "Palm moving too fast", metrics);
      else record("contact", "Rest match", metrics);
      result.restMatch = true;
    }
    return { reset, evaluate, prior: () => prior, read: () => result };
  }
  const channels = { left: channel("left"), right: channel("right") };
  function reset(reason?: string) {
    useImage = false;
    channels.left.reset(reason);
    channels.right.reset(reason);
  }
  function read(now: number) {
    if (now - time > limits.ageMs || now < time) reset("Stale observation");
    return { left: channels.left.read(), right: channels.right.read() };
  }
  function observe(observation: HandObservation, now: number, reference?: Reference) {
    const { frame, sessionId } = observation;
    if (sessionId < session || (sessionId === session && frame.sequence <= sequence)) return read(now);
    const dt = frame.observedAtMs - time;
    const changed = sessionId !== session;
    session = sessionId;
    sequence = frame.sequence;
    gap = !changed && dt > limits.gapMs;
    if (changed || gap) reset();
    const interrupted = !changed && (dt <= 0 || frame.mediaTimeSeconds <= media);
    time = frame.observedAtMs;
    media = frame.mediaTimeSeconds;
    if (interrupted || frame.discontinuity || frame.width !== width || frame.height !== height ||
      !Number.isFinite(time + media + now) || now < time || now - time > limits.ageMs) {
      reset("Interrupted timing or camera change");
      return read(now);
    }
    const detected = observation.hands.map(hand => palmGeometry(hand, width, height, Boolean(standard)));
    const palms = detected.filter(palm => palm !== null);
    if (detected.length > 2 || (!standard && palms.length !== detected.length)) {
      reset("Invalid hand geometry");
      return read(now);
    }
    const step = (sensor: Sensor, prior: Palm) => limits.maxStep * (references?.rest[sensor].mean[2] ?? prior.width);
    const candidates = (sensor: Sensor) => {
      const prior = channels[sensor].prior();
      const opposite = sensor === "left" ? "right" : "left";
      const inside = palms.filter(palm => occupancy(palm, profile.regions[sensor]).inside);
      if (inside.length) return inside;
      return palms.filter(palm => {
        const presence = occupancy(palm, profile.regions[sensor]);
        if (occupancy(palm, profile.regions[opposite]).inside) return false;
        if (presence.inside || presence.overlap >= limits.overlap) return true;
        if (!prior) return false;
        const delta = distance(prior.center, palm.center, aspect);
        const other = channels[opposite].prior();
        if (other && distance(other.center, palm.center, aspect) + virtualLimits.tie * prior.width < delta) return false;
        return delta <= step(sensor, prior);
      });
    };
    const options = { left: candidates("left"), right: candidates("right") };
    const assigned = validRegions(profile.regions) &&
      new Set(observation.hands.map(hand => hand.detectionIndex)).size === observation.hands.length;
    const image = reference ? reference.left.space === "image" : useImage;
    const poses = observation.hands.map(hand => posture(hand, aspect, image));
    if (!reference && !image && poses.some(p => p?.space === "image")) {
      useImage = true;
      for (const [i, pose] of poses.entries()) {
        if (pose?.space === "world") poses[i] = posture(observation.hands[i], aspect, true);
      }
    }
    for (const sensor of sensors) {
      const own = options[sensor], other = options[sensor === "left" ? "right" : "left"];
      const ambiguous = own.length > 1 || (own.length === 1 && other.includes(own[0]));
      const palm = ambiguous ? null : own[0] ?? null;
      const prior = channels[sensor].prior();
      if (prior && palm && distance(prior.center, palm.center, aspect) > step(sensor, prior)) channels[sensor].reset();
      const missing = ambiguous ? "Ambiguous assignment" : detected.length !== palms.length ? "Invalid hand geometry" : palms.length ? "No palm in region or within reach" : "No visible hand";
      channels[sensor].evaluate(palm, dt, missing);
      if (!palm) {
        channels[sensor].read().candidates = detected.flatMap((candidate, i) => candidate ? [{
          id: observation.hands[i].detectionIndex,
          area: palmArea(candidate.anchors, profile.regions[sensor])?.fraction ?? 0,
          inside: occupancy(candidate, profile.regions[sensor]).inside,
        }] : []);
        continue;
      }
      const index = detected.indexOf(palm);
      const hand = observation.hands[index];
      const ref = reference?.[sensor];
      const pose = poses[index];
      const reading = channels[sensor].read();
      reading.detectedLabel = hand.handedness[0]?.categoryName;
      reading.handednessScore = hand.handedness[0]?.score;
      if (pose && reading.metrics) {
        const { normal, label, curls, extended, fingers, facing } = pose;
        const sameSpace = (ref?.space ?? "world") === pose.space;
        const shape = sameSpace ? ref?.shape : undefined;
        const similarity = shape && fingers.map((f, i) => Math.abs(f.depth - shape.depth[i]) / shape.tolerance[i]);
        if (pose.space === "image") reading.fallback = pose.fallback;
        reading.flat = { normal, label, space: pose.space };
        reading.placement = { id: hand.detectionIndex, assigned, fingers, facing, similarity, inside: reading.metrics.inside, label, curls, extended,
          spaceMismatch: !!ref && !sameSpace, matched: ref?.label === label && sameSpace, deviation: ref && sameSpace ? degrees(normal, ref.normal) : null };
      }
    }
    return read(now);
  }
  return { observe, read, reset };
}
