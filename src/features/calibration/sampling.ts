import { posture, postureIssue } from "../vision/placement";
import type { HandObservation } from "../vision/hand-observation";
import { assignHands, assignMovingHands, distance, occupancy, palmGeometry, sensors, type Assignment, type Regions } from "./geometry";

export type ReferenceKind = "rest" | "hover" | "release";
export type FeatureSummary = { mean: number[]; variance: number[]; stability: number; displacement: number; landmarkDisplacement: number; peakVelocity: number; departureMs: number | null };
export type Reference = { count: number; durationMs: number; left: FeatureSummary; right: FeatureSummary };
export const featureNames = ["centerX", "centerY", "palmWidth", "palmLength", "directionX", "directionY", "relativeNormalX", "relativeNormalY", "relativeNormalZ", "regionOverlap"];
export type Sample = { time: number; assignment: Assignment };
export const samplingDefaults = { durationMs: 2500, minimumSamples: 12, maximumGapMs: 350, maximumSamples: 180, maximumStability: 0.18 };

export function summarize(samples: Sample[], regions: Regions, aspect: number, baseline?: Sample): Reference {
  const durationMs = samples.at(-1)!.time - (baseline?.time ?? samples[0].time);
  const summary = (sensor: "left" | "right"): FeatureSummary => {
    const values = samples.map(({ assignment }) => {
      const p = assignment[sensor];
      return [p.center.x, p.center.y, p.width, p.length, Math.cos(p.angle), Math.sin(p.angle), ...p.normal, occupancy(p, regions[sensor]).overlap];
    });
    const mean = values[0].map((_, i) => values.reduce((sum, row) => sum + row[i], 0) / values.length);
    const variance = mean.map((m, i) => values.reduce((sum, row) => sum + (row[i] - m) ** 2, 0) / values.length);
    const origin = (baseline ?? samples[0]).assignment[sensor];
    let displacement = 0, landmarkDisplacement = 0, peakVelocity = 0, departureMs: number | null = null;
    samples.forEach((sample, i) => {
      const d = distance(sample.assignment[sensor].center, origin.center, aspect) / origin.width;
      displacement = Math.max(displacement, d);
      const anchors = sample.assignment[sensor].anchors;
      landmarkDisplacement = Math.max(landmarkDisplacement, Math.sqrt(anchors.reduce((sum, point, index) => sum + distance(point, origin.anchors[index], aspect) ** 2, 0) / anchors.length) / origin.width);
      if (d >= 0.5 && departureMs === null) departureMs = sample.time - (baseline?.time ?? samples[0].time);
      if (i) {
        const previous = samples[i - 1], dt = (sample.time - previous.time) / 1000;
        if (dt > 0) peakVelocity = Math.max(peakVelocity, distance(sample.assignment[sensor].center, previous.assignment[sensor].center, aspect) / origin.width / dt);
      }
    });
    return { mean, variance, stability: Math.sqrt(variance[0] + variance[1] * aspect ** 2) / mean[2], displacement, landmarkDisplacement, peakVelocity, departureMs };
  };
  return { count: samples.length, durationMs, left: summary("left"), right: summary("right") };
}

export function createCollector(kind: ReferenceKind, regions: Regions, sessionId: number, width: number, height: number, durationMs = samplingDefaults.durationMs, baseline?: Sample, minimumSamples = samplingDefaults.minimumSamples) {
  const samples: Sample[] = [];
  let sequence = -1;
  let lastMediaTime = -Infinity;
  let failure: string | null = null;
  let issue: string | null = null;
  let result: Reference | null = null;
  const aspect = height / width;
  return {
    push(observation: HandObservation) {
      if (failure || result) return;
      const time = observation.frame.observedAtMs;
      if (observation.sessionId !== sessionId || observation.frame.width !== width || observation.frame.height !== height || observation.frame.discontinuity) { failure = "Camera or tracking changed. Repeat this reference."; return; }
      if (observation.frame.sequence <= sequence || (baseline && time <= baseline.time)) return;
      const previous = samples.at(-1) ?? baseline;
      if (!Number.isFinite(time) || !Number.isFinite(observation.frame.mediaTimeSeconds) || observation.frame.mediaTimeSeconds <= lastMediaTime || (previous && (time <= previous.time || time - previous.time > samplingDefaults.maximumGapMs))) { failure = "Observation timing was interrupted. Repeat this reference."; return; }
      sequence = observation.frame.sequence;
      lastMediaTime = observation.frame.mediaTimeSeconds;
      const palms = observation.hands.map((hand) => palmGeometry(hand, width, height));
      const older = samples.at(-2) ?? (samples.length === 1 ? baseline : undefined);
      const assignment = palms.every((p) => p !== null) ? kind === "release" && previous ? assignMovingHands(palms, previous.assignment, older?.assignment ?? null, time - previous.time, older ? previous.time - older.time : 0, aspect) : assignHands(palms, regions, aspect, previous?.assignment) : null;
      if (!assignment) {
        issue = observation.hands.length < 2 ? "Both hands need to be visible." : kind === "release" ? "Hand identity is uncertain. Keep both hands visible." : "Place one hand inside each sensor region.";
        if (kind !== "release") failure = issue;
        return;
      }
      if (kind === "rest") {
        for (const hand of observation.hands) {
          const pose = posture(hand, aspect);
          const reason = pose ? postureIssue(pose) : "uncertain hand geometry";
          if (reason) {
            failure = reason === "palm facing up" ? "Turn both palms down and repeat capture." : "Rest both hands flat · " + reason;
            return;
          }
        }
      }
      issue = null;
      samples.push({ time, assignment });
      const elapsed = time - (baseline?.time ?? samples[0].time);
      if (elapsed < durationMs && samples.length < samplingDefaults.maximumSamples) return;
      if (elapsed < durationMs || samples.length < minimumSamples) { failure = "Not enough observations. Try again with steady tracking."; return; }
      const summary = summarize(samples, regions, aspect, baseline);
      if (kind !== "release" && sensors.some((sensor) => summary[sensor].stability > samplingDefaults.maximumStability || Math.sqrt(summary[sensor].variance[2]) / summary[sensor].mean[2] > 0.2 || summary[sensor].variance[4] + summary[sensor].variance[5] > 0.1)) { failure = "Hands moved too much. Hold the reference pose still."; return; }
      if (kind === "release" && sensors.some((sensor) => summary[sensor].departureMs === null)) { failure = "Movement was too small to characterize. Repeat your natural movement toward the cube."; return; }
      result = summary;
    },
    snapshot() { return { count: samples.length, elapsedMs: samples.length ? samples.at(-1)!.time - (baseline?.time ?? samples[0].time) : 0, lastTime: samples.at(-1)?.time ?? baseline?.time ?? null, last: samples.at(-1) ?? null, result, failure, issue }; },
  };
}
