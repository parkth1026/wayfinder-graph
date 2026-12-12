import { createButton } from "./dom.js";
import { PAGE } from "./workspace.js";
import type { AppState, BillboardNodeDto, BillboardQueryData } from "./types.js";

type Row = [node: BillboardNodeDto, depth: number, branch: boolean, expanded: boolean];
type WindowOptions = {
  data: BillboardQueryData;
  flat: boolean;
  state: AppState;
  expanded: (node: Pick<BillboardNodeDto, "iid" | "autoExpanded">) => boolean;
  load: (ids: number[]) => Promise<BillboardNodeDto[] | undefined>;
  render: (refresh: () => void, ...row: Row) => HTMLElement;
  save: () => void;
};

function* visibleRows({ data, flat, expanded }: WindowOptions): Generator<[number, number, boolean, boolean]> {
  if (flat) {
    const ids = data.rowIndex?.flat ?? data.nodes.filter(n => n.isHit).map(n => n.iid);
    for (const iid of ids) yield [iid, 0, false, false];
    return;
  }
  const byId = new Map((data.rowIndex?.branches ?? data.nodes).map(node => [node.iid, node]));
  const stack = [data.rootIids.values()];
  while (stack.length) {
    const current = stack[stack.length - 1].next();
    if (current.done) {
      stack.pop();
      continue;
    }
    const node = byId.get(current.value);
    const branch = !!node?.childIids.length;
    const open = branch && expanded(node);
    yield [current.value, stack.length - 1, branch, open];
    if (open) stack.push(node.childIids.values());
  }
}

export function mountBillboardRows(root: HTMLElement, options: WindowOptions): void {
  const { state, render, save } = options;
  const mounted = new Map<number, { expanded: boolean; element: HTMLElement }>();
  const list = document.createElement("div");
  list.className = "billboard-list";
  list.dataset.testid = "billboard-list";
  const previous = createButton("", () => move(-PAGE));
  previous.id = "previousRows";
  const more = createButton("", () => move(PAGE));
  more.id = "loadMoreRows";
  async function move(delta: number) {
    state.listLimit += delta;
    await draw();
    if (!list.isConnected) return;
    const pos = delta > 0 ? PAGE : 0;
    const next = list.children[pos]?.querySelector<HTMLElement>("[data-row-open]");
    next?.focus({ preventScroll: true });
    next?.scrollIntoView({ block: "center" });
    save();
  }
  async function draw(): Promise<void> {
    let count = 0;
    const range: [number, number, boolean, boolean][] = [];
    for (const row of visibleRows(options)) {
      if (count < state.listLimit && count >= state.listLimit - PAGE * 2) range.push(row);
      count++;
    }
    if (state.listLimit - PAGE >= count && state.listLimit > PAGE) {
      state.listLimit = Math.max(PAGE, Math.ceil(count / PAGE) * PAGE);
      return draw();
    }
    const start = Math.max(0, state.listLimit - PAGE * 2);
    const end = start + range.length;
    const visible = new Set(range.map(([id]) => id));
    let byId = new Map(options.data.nodes.map(node => [node.iid, node]));
    if (range.some(([iid]) => !byId.has(iid))) {
      list.inert = true;
      previous.disabled = more.disabled = true;
      const nodes = await options.load([...visible]);
      if (!list.isConnected || !nodes) return;
      options.data.nodes = nodes;
      byId = new Map(nodes.map(node => [node.iid, node]));
      previous.disabled = more.disabled = list.inert = false;
    }
    for (const [iid, row] of mounted) {
      if (visible.has(iid)) continue;
      row.element.remove();
      mounted.delete(iid);
    }
    for (const [index, [iid, depth, branch, expanded]] of range.entries()) {
      const old = mounted.get(iid);
      if (old && old.expanded === expanded) continue;
      const element = render(draw, byId.get(iid)!, depth, branch, expanded);
      if (old) old.element.replaceWith(element);
      else list.insertBefore(element, list.children[index] ?? null);
      mounted.set(iid, { element, expanded });
    }
    previous.hidden = !start;
    previous.textContent = `上一批 · 当前 ${start + 1}–${end} / ${count}`;
    more.hidden = end >= count;
    more.textContent = `加载更多 · 当前 ${start + 1}–${end} / ${count}`;
  }
  draw();
  root.append(previous, list, more);
}
