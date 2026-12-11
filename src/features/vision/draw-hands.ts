import type { HandObservation } from "./hand-observation";

export const handConnections = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

export function displayPoint(x: number, y: number, sourceWidth: number, sourceHeight: number, width: number, height: number, mirrored: boolean) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const fittedWidth = sourceWidth * scale;
  const fittedHeight = sourceHeight * scale;
  return { x: (width - fittedWidth) / 2 + (mirrored ? 1 - x : x) * fittedWidth, y: (height - fittedHeight) / 2 + y * fittedHeight };
}

export function drawHands(canvas: HTMLCanvasElement, observation: HandObservation | null, mirrored: boolean) {
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) { canvas.width = pixelWidth; canvas.height = pixelHeight; }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!observation || !width || !height || observation.frame.width <= 0 || observation.frame.height <= 0) return;
  observation.hands.forEach((hand, index) => {
    const point = (i: number) => displayPoint(hand.landmarks[i].x, hand.landmarks[i].y, observation.frame.width, observation.frame.height, width, height, mirrored);
    context.lineCap = "round";
    context.setLineDash(index ? [5, 3] : []);
    for (const [color, lineWidth] of [["#10251f", 5], [index ? "#f5cc75" : "#b6f1df", 2]] as const) {
      context.strokeStyle = color;
      context.lineWidth = lineWidth;
      context.beginPath();
      for (const [start, end] of handConnections) {
        const a = point(start), b = point(end);
        context.moveTo(a.x, a.y); context.lineTo(b.x, b.y);
      }
      context.stroke();
    }
    context.setLineDash([]);
    hand.landmarks.forEach((_, i) => {
      const p = point(i);
      context.beginPath();
      context.arc(p.x, p.y, 3, 0, Math.PI * 2);
      context.fillStyle = index ? "#f5cc75" : "#b6f1df";
      context.fill();
      context.strokeStyle = "#10251f";
      context.lineWidth = 1.5;
      context.stroke();
    });
  });
}
