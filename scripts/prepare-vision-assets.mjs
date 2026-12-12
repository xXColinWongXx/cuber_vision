import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const runtime = "tasks-vision-1.3.0";
const assets = [
  ["vision_bundle.mjs", "vision_bundle.mjs", "3fafd86d571630b39ca04db9b4c86e78b08cee5aade8896f67e6adc806c058f6"],
  ["wasm/vision_wasm_module_internal.js", "vision_wasm_module_internal.js", "60f92fa181c2f69b390936f1ecc8951279ecfb77758fe523be4963b600b11bb7"],
  ["wasm/vision_wasm_module_internal.wasm", "vision_wasm_module_internal.wasm", "d3c2e60a107080fe70d88992e7e688f26c4c549d7114ade2a72911957040a747"],
  ["LICENSE", "LICENSE", "8707eef0533987efc5b155d64761eeb6e20793f50b9bd1a68dad1cf4719d0ed8"],
  ["NOTICE", "NOTICE", "6ea6fdeafccf3ca9bc2b9d48a0230300363f2645ed4d9eeadb3768ea362662ee"],
];
const modelPath = new URL("public/vision/hand-landmarker-float16-1/hand_landmarker.task", root);
const modelUrl = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const modelHash = "fbc2a30080c3c557093b5ddfc334698132eb341044ccee322ccf8bcf3607cde1";
const check = process.argv.includes("--check");
function verify(bytes, hash, name) {
  if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new Error(`Unexpected asset checksum: ${name}`);
}
const pkg = JSON.parse(await readFile(new URL("node_modules/@mediapipe/tasks-vision/package.json", root), "utf8"));
if (pkg.version !== "1.3.0") throw new Error("Vision assets require @mediapipe/tasks-vision 1.3.0");
await mkdir(new URL(`public/vision/${runtime}/`, root), { recursive: true });
await mkdir(new URL("public/vision/hand-landmarker-float16-1/", root), { recursive: true });
for (const [source, name, hash] of assets) {
  const target = new URL(`public/vision/${runtime}/${name}`, root);
  const original = await readFile(check ? target : new URL(`node_modules/@mediapipe/tasks-vision/${source}`, root));
  const bytes = name === "NOTICE" ? Buffer.from(original.toString("utf8").replace(/[ \t]+$/gm, "")) : original;
  verify(bytes, hash, name);
  if (!check) await writeFile(target, bytes);
}
let model;
try { model = await readFile(modelPath); } catch (error) {
  if (check || error.code !== "ENOENT") throw error;
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error(`Model download failed: ${response.status}`);
  model = Buffer.from(await response.arrayBuffer());
}
verify(model, modelHash, fileURLToPath(modelPath));
if (!check) {
  await writeFile(modelPath, model);
  await writeFile(new URL("public/vision/hand-landmarker-float16-1/LICENSE", root), await readFile(new URL(`public/vision/${runtime}/LICENSE`, root)));
}
verify(await readFile(new URL("public/vision/hand-landmarker-float16-1/LICENSE", root)), assets[3][2], "model license");
await readFile(new URL("public/vision/hand-landmarker-float16-1/NOTICE.txt", root));
console.log("Pinned vision assets verified.");
