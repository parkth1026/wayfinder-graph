import type { BillboardHost, BillboardQueryData, GraphView, ProjectView } from "../../web-src/types.js";

export const billboard: ProjectView<BillboardQueryData, BillboardHost> = {
  render(host, data) {
    const list = document.createElement("ol");
    for (const issue of data.nodes.filter(n => n.isHit)) {
      const item = document.createElement("li");
      const title = document.createElement("button");
      title.value = String(issue.iid);
      title.textContent = issue.title;
      title.onclick = () => host.openReader(issue.iid);
      const path = document.createElement("button");
      path.value = "path_" + issue.iid;
      path.textContent = "路径 " + issue.iid;
      path.onclick = () => host.navigate("graph", issue.iid, path.value);
      item.append(title, path);
      list.append(item);
    }
    host.dom.mainContent?.replaceChildren(list);
  },
  focusFirst(root) { root.querySelector<HTMLElement>("li button")?.focus(); },
  restoreFocus(root, { iid, trigger }) {
    (root.querySelector<HTMLElement>('button[value="' + (trigger ?? iid) + '"]') ?? root).focus();
  },
};

export const graph: GraphView = {
  render(host, data) {
    const root = host.dom.mainContent;
    if (!root) return;
    const group = document.createElement("nav");
    for (const issue of data.nodes) {
      const link = document.createElement("a");
      link.href = "#" + issue.iid;
      link.textContent = issue.title;
      if (issue.iid === data.focusIid) link.setAttribute("aria-current", "true");
      link.onclick = event => {
        event.preventDefault();
        host.openReader(issue.iid);
      };
      group.append(link);
    }
    root.replaceChildren(group);
    if (document.activeElement === root) group.querySelector<HTMLElement>("[aria-current]")?.focus();
  },
  locate(state, iid) { state.selected = state.starFocusIid = iid; },
  focusFirst(root) { root.querySelector<HTMLElement>("nav a")?.focus(); },
  restoreFocus(root, { iid }) {
    (root.querySelector<HTMLElement>('nav a[href="#' + iid + '"]') ?? root).focus();
  },
};
