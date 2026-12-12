// Local preview of the actual web/ build and Backend, with disposable stores and isolated upstreams.
import { startReviewWorkspace, hasPrivateGitLab } from "../acceptance/lib/review-workspace.mjs";

const workspace = await startReviewWorkspace({ isolatedWriteTest: process.argv.includes("--test-writes") });
const { ghBase, glBase } = workspace;
console.log(JSON.stringify({
  github: ghBase + "/?project=1001",
  gitlab: glBase + "/?project=2390",
  gitlabScope: hasPrivateGitLab ? "recorded" : "synthetic",
  conflicts: ghBase + "/?project=1002",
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
