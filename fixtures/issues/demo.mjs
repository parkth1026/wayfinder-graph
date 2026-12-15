import { loadIssueFixture, validateDataset } from "./index.mjs";

const projects = [
  {
    source: "github-diamond",
    name: "storefront",
    titles: {
      1: "Launch search",
      2: "Define the search API",
      3: "Build the search bar",
      4: "Add search filters",
      5: "Test search filters",
    },
  },
  {
    source: "gitlab-two-hop",
    name: "billing",
    titles: {
      1: "Launch invoicing",
      2: "Send the first invoice",
      10: "Check invoice totals",
      11: "Calculate line items",
      12: "Set invoice rules",
    },
  },
];

export function loadDemoProjects() {
  return projects.map(({ source, name, titles }) => {
    const data = loadIssueFixture(source);
    data.repo = "demo/" + name;
    data.fixtureId = "readme-v1-" + name;
    data.provenance = { kind: "synthetic", source, version: 1 };
    for (const issue of data.issues) {
      issue.title = titles[issue.id];
      issue.url = `https://${data.platform}.example.com/${data.repo}/issues/${issue.id}`;
      issue.tags = [issue.id === 1 ? "wayfinder:map" : "wayfinder:task"];
    }
    if (name === "storefront") {
      data.edges = data.edges.filter(edge => !(edge.from === 3 && edge.to === 5));
      data.issues.find(issue => issue.id === 4).body =
        "## Requirements\n\nFilter results by price and category. Keep filters when sorting results.";
    }
    return validateDataset(data);
  });
}
