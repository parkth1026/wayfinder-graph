import { accessKey } from "./api.js";
import { createButton } from "./dom.js";
import type { AccessContextRef, AppContext } from "./types.js";

export interface Destination {
  accessContext: AccessContextRef;
  projectId: string;
  path: string;
  iid: number;
}

export function destination(ctx: AppContext, iid: number): Destination {
  const projectId = String(ctx.state.projectId);
  return {
    accessContext: ctx.backendInfo!.accessContext,
    projectId,
    path: ctx.projects.find((p) => String(p.id) === projectId)?.path ?? projectId,
    iid,
  };
}

export function sameProject(a: Destination, b: Destination) {
  return a.projectId === b.projectId && accessKey(a.accessContext) === accessKey(b.accessContext);
}

const handoffSlot = "wayfinder:reader:handoff";
export function pin(target: Destination) {
  try {
    if (accessKey(target.accessContext)) sessionStorage.setItem(handoffSlot, JSON.stringify(target));
  } catch {
    /* Storage may be disabled. The current reading trail still owns its target. */
  }
}

export function pinned(fallback: Destination): Destination {
  try {
    const saved: Destination = JSON.parse(sessionStorage.getItem(handoffSlot) ?? "null");
    const key = accessKey(saved?.accessContext);
    if (
      !key ||
      typeof saved.path !== "string" ||
      !/^\d+$/.test(saved.projectId) ||
      !Number.isSafeInteger(saved.iid) ||
      saved.iid < 1
    )
      return fallback;
    // A revoked or still loading grant must not silently retarget a handoff.
    return saved;
  } catch {
    /* Ignore inaccessible or malformed session entries. */
  }
  return fallback;
}

export function canCopy(ctx: AppContext, here: Destination, target: Destination): boolean {
  if (sameProject(here, target)) return true;
  const key = accessKey(target.accessContext);
  return Boolean(key && ctx.selectedProject?.(key, target.projectId));
}

function noteKey(target: Destination) {
  const access = accessKey(target.accessContext);
  return access ? JSON.stringify(["wayfinder:reader:notes", access, target.projectId, target.iid]) : null;
}

export function readNote(target: Destination) {
  const key = noteKey(target);
  try {
    const note = JSON.parse((key && localStorage.getItem(key)) || "{}");
    return {
      text: typeof note.text === "string" ? note.text : "",
      choice: typeof note.choice === "string" ? note.choice : "",
    };
  } catch {
    return { text: "", choice: "" };
  }
}

export function notes(target: Destination, human: boolean) {
  const box = document.createElement("section");
  box.className = "reader-notes";
  const key = noteKey(target),
    value = readNote(target);
  const title = document.createElement("h3"),
    state = document.createElement("p");
  state.setAttribute("role", "status");
  state.textContent = "自动保存到此浏览器，复制交接时一并附上。不会写入平台。";
  title.textContent = human ? "本地决策与备注" : "本地备注";
  box.append(title, state);
  const save = () => {
    try {
      if (!key) throw new Error();
      if (!value.choice && !value.text) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      state.textContent = "已保存到此浏览器，复制交接时一并附上。不会写入平台。";
    } catch {
      state.textContent = "无法保存本机备注，请备份输入的内容。";
    }
  };
  if (human) {
    const choices = document.createElement("div");
    for (const choice of ["先核对依据", "列出备选方案", "暂缓处理"]) {
      const option = createButton(choice, () => {
        value.choice = value.choice === choice ? "" : choice;
        for (const item of choices.querySelectorAll("button"))
          item.setAttribute("aria-pressed", String(item.textContent === value.choice));
        save();
      });
      option.setAttribute("aria-pressed", String(choice === value.choice));
      choices.append(option);
    }
    box.append(choices);
  }
  const input = document.createElement("textarea");
  input.value = value.text;
  input.rows = 4;
  input.placeholder = "记录判断、假设或下一步…";
  input.setAttribute("aria-label", "本地备注");
  input.oninput = () => {
    value.text = input.value;
    save();
  };
  box.append(
    input,
    createButton("清空备注", () => {
      value.text = input.value = "";
      save();
      input.focus();
    }),
  );
  return box;
}
