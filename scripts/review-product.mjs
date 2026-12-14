// Local preview of the actual web/ build and Backend, with disposable stores and isolated upstreams.
import { startReviewWorkspace, hasPrivateGitLab } from "../acceptance/lib/review-workspace.mjs";

const workspace = await startReviewWorkspace({ hub: true, isolatedWriteTest: process.argv.includes("--test-writes") });
const { hubBase, ghEntry, glEntry } = workspace;
console.log(JSON.stringify({
  portfolio: ghEntry,
  hub: hubBase + "/",
  github: ghEntry + "?project=1001",
  gitlab: glEntry + "?project=2390",
  gitlabScope: hasPrivateGitLab ? "recorded" : "synthetic",
  conflicts: ghEntry + "?project=1002",
  upstream: "isolated",
  writes: process.argv.includes("--test-writes") ? "isolated" : "disabled",
}));
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await workspace.close();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
