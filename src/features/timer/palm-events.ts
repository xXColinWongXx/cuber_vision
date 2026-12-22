import { areaOptions } from "../vision/placement";
import { distance, sensors, type Sensor } from "../calibration/geometry";
import type { Feature } from "../vision/virtual-sensor";

export const startOptions = [0.08, 0.11, 0.15];
export const stopOptions = areaOptions;
export const defaultEvents = { start: 0.11, stop: 0.9 };
export type EventSettings = typeof defaultEvents;
type Features = Record<Sensor, Feature | undefined>;
export const confirmationGap = 180;
export const motionLimits = {
  noiseFloor: 0.025, noiseCeiling: 0.06, coherence: 0.55,
  strong: 1.5, speed: 1.2, retreat: 0.07, excursion: 0.11, clearArea: 0.65,
  minScale: 0.55, maxScale: 1.65, maxReturnStep: 0.16, returnSpeed: 1.8,
};

type Hand = {
  base: Feature; previous?: Feature; displacement: number; peak: number;
  expansion: number; expandingSince: number | null; lifted: boolean; noise: number; speed: number; coherent: number; candidate: number | null;
  away: boolean; returned: boolean; reason: string;
};

function reference(base: Feature, jitter: number): Hand {
  return { base, expansion: 0, expandingSince: null, lifted: false, previous: base, displacement: 0, peak: 0, speed: 0, coherent: 0,
    noise: Math.min(motionLimits.noiseCeiling, Math.max(motionLimits.noiseFloor, jitter * 2)),
    candidate: null, away: false, returned: false, reason: "Waiting for movement" };
}

export function capture(left: Feature, right: Feature, time: number, noise: Record<Sensor, number>) {
  return { left: reference(left, noise.left), right: reference(right, noise.right), time,
    arrival: null as number | null, rejection: "" };
}
export type Motion = ReturnType<typeof capture>;

function movement(hand: Hand, palm: Feature | undefined, dt: number, aspect: number) {
  const previous = hand.previous;
  if (!palm) return { ...hand, previous: undefined, expandingSince: null, candidate: null, speed: 0, coherent: 0, reason: "No assigned palm" };
  const displacement = distance(hand.base, palm, aspect) / hand.base.width;
  const step = previous ? distance(previous, palm, aspect) / hand.base.width : 0;
  const aligned = Math.min(step, palm.step);
  const forward = displacement - hand.displacement;
  const coherent = forward < -hand.noise ? 0 : hand.coherent + Math.max(0, Math.min(forward, aligned));
  const speed = previous && dt > 0 ? (hand.speed + aligned * 1000 / dt) / 2 : 0;
  const expansion = palm.length && hand.base.length
    ? Math.min(palm.width / hand.base.width, palm.length / hand.base.length) - 1 : 0;
  return { ...hand, expansion, previous: palm, speed, displacement, coherent, peak: Math.max(hand.peak, displacement) };
}

function departure(hand: Hand, time: number, threshold: number) {
  const palm = hand.previous;
  if (!palm) return hand;
  if (palm.reacquired) return { ...hand, candidate: null, reason: "Missing continuous assignment" };
  const { displacement, noise, coherent, base } = hand;
  const minimum = Math.max(threshold, noise * 2);
  if (hand.expansion >= minimum) {
    const since = hand.expandingSince;
    if (since !== null && time > since && time - since <= confirmationGap)
      return { ...hand, candidate: since, lifted: true, away: true, reason: "Sustained palm expansion" };
    return { ...hand, expandingSince: time, candidate: time, reason: "Confirming palm expansion" };
  }
  if (hand.expandingSince !== null) hand = { ...hand, expandingSince: null, candidate: null };
  if (displacement < Math.max(noise, minimum / 2))
    return { ...hand, candidate: null, reason: "Within movement noise" };
  if (coherent < motionLimits.coherence * displacement)
    return { ...hand, candidate: null, reason: "Palm landmarks disagree" };
  const candidate = hand.candidate !== null && time - hand.candidate <= confirmationGap ? hand.candidate : time;
  const supporting = base.area - palm.area >= 0.1 || Math.abs(palm.width / base.width - 1) >= 0.08;
  const alignedReach = displacement >= minimum * 1.15 && palm.step >= displacement * 0.9;
  const decisive = alignedReach || displacement >= minimum * motionLimits.strong || (supporting && displacement >= minimum);
  const confirmed = displacement >= minimum && (time > candidate || (decisive && hand.speed >= motionLimits.speed));
  return { ...hand, candidate, reason: confirmed ? "Coherent departure" : "Awaiting sustained movement", away: confirmed };
}

function arrival(hand: Hand, previous: Hand, dt: number, aspect: number, threshold: number, confirming: boolean) {
  const palm = hand.previous;
  if (!palm) return { ...hand, away: true, returned: false };
  const scale = palm.width / hand.base.width;
  const away = hand.away || palm.area < motionLimits.clearArea || hand.displacement >= motionLimits.excursion;
  const retreat = hand.peak - hand.displacement;
  const approaching = previous.displacement > hand.displacement || (previous.previous?.area ?? 0) < palm.area;
  const returned = hand.returned || (hand.lifted && hand.expansion <= hand.noise * 2) || !previous.previous || previous.previous.area < threshold || retreat >= motionLimits.retreat;
  let reason = "";
  if (palm.area < threshold) reason = "Insufficient return area";
  else if (scale < motionLimits.minScale || scale > motionLimits.maxScale) reason = "Implausible palm scale";
  else if (hand.lifted && hand.expansion > hand.noise * 2) reason = "Palm still enlarged after lift";
  else if (away && !returned) reason = "Waiting for return after departure";
  else if (previous.previous && (confirming || !approaching) && previous.previous.area >= threshold) {
    const step = distance(previous.previous, palm, aspect) / hand.base.width;
    if (step > motionLimits.maxReturnStep || step * 1000 / dt > motionLimits.returnSpeed ||
      (confirming && step > hand.noise && hand.displacement > previous.displacement && hand.speed >= previous.speed))
      reason = "Moving through region";
  }
  return { ...hand, away, returned: palm.area >= threshold && returned, reason };
}

export function detect(motion: Motion, features: Features, time: number, aspect: number, settings: EventSettings, running: boolean, missing: (key: Sensor) => string) {
  const interval = time - motion.time;
  const next = { ...motion, time, rejection: "" };
  for (const key of sensors) {
    const prior = motion[key];
    const hand = movement(interval > confirmationGap ? { ...prior, candidate: null, expandingSince: null, coherent: 0, speed: 0 } : prior, features[key], interval, aspect);
    if (!hand.previous) hand.reason = missing(key);
    if (running) hand.candidate = prior.candidate;
    next[key] = running ? arrival(hand, motion[key], interval, aspect, settings.stop, motion.arrival !== null) : departure(hand, time, settings.start);
  }
  if (!running) {
    const departed = sensors.filter(key => next[key].away).sort((a, b) => next[a].candidate! - next[b].candidate!)[0];
    if (departed) return { motion: next, departed, onset: next[departed].candidate };
    next.rejection = sensors.map(key => key + " " + next[key].reason).join(" · ");
  } else {
    const rejected = sensors.find(key => next[key].reason);
    if (rejected) {
      next.arrival = null;
      next.rejection = rejected + " " + next[rejected].reason;
    } else if (motion.arrival !== null && interval <= confirmationGap && sensors.every(key => !features[key]?.reacquired)) {
      return { motion: next, onset: motion.arrival };
    } else {
      next.arrival = time;
      next.rejection = "Awaiting second bilateral observation";
    }
  }
  return { motion: next, onset: null };
}
