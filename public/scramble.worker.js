import { randomScrambleForEvent } from "./cubing-runtime/scramble/index.js";
import { setSearchDebug } from "./cubing-runtime/search/index.js";

setSearchDebug({ logPerf: false, scramblePrefetchLevel: "none" });
self.onmessage = async ({ data }) => {
  try {
    self.postMessage((await randomScrambleForEvent(data)).toString());
  } catch {
    self.postMessage(null);
  }
};
