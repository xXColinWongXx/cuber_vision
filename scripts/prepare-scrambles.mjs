import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const entry = import.meta.resolve("cubing/scramble");
const root = dirname(dirname(fileURLToPath(entry)));
const output = "public/cubing-runtime";
const random = createRequire(entry).resolve.paths("random-uint-below")
  .map(path => join(path, "random-uint-below/dist/esm/index.js")).find(existsSync);
if (!random) throw new Error("Missing cubing random number dependency");
const visited = new Set();

async function emit(name, source = join(root, name)) {
  if (visited.has(name)) return;
  visited.add(name);
  const code = await readFile(source, "utf8");
  const target = join(output, name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, code.replaceAll('"random-uint-below"', '"./random.js"'));
  for (const [, path] of code.matchAll(/(?:from |import |import\()"([.][^"]+\.js)"/g)) {
    await emit(join(dirname(name), path));
  }
}

await emit("chunks/random.js", random);
await emit("scramble/index.js");
await emit("search/index.js");
