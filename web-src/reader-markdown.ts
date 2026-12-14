import { marked, type Token, type Tokens } from "marked";

export function renderDocument(source: string, known: ReadonlySet<number>): DocumentFragment {
  const documentBody = document.createDocumentFragment();
  const el = <K extends keyof HTMLElementTagNameMap>(name: K, text?: string) => {
    const element = document.createElement(name);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const href = (input: string) => {
    if (!/^https?:\/\//i.test(input)) return null;
    try {
      const url = new URL(input);
      return url.password || url.username ? null : url.href;
    } catch {
      return null;
    }
  };
  const text = (out: ParentNode, value: string, link: boolean) => {
    if (link || !value.includes("#")) return out.append(value);
    let offset = 0;
    for (const match of value.matchAll(/(?<![\w/#])#(\d+)\b/g)) {
      const id = Number(match[1]);
      if (!known.has(id) || !Number.isSafeInteger(id) || id < 1) continue;
      const ref = el("button", match[0]);
      ref.className = "md-issue-ref";
      ref.type = "button";
      ref.dataset.mdIssue = String(id);
      out.append(value.slice(offset, match.index), ref);
      offset = match.index + match[0].length;
    }
    out.append(value.slice(offset));
  };
  const append = (out: ParentNode, tokens: Token[], link = false) => {
    for (const token of tokens) {
      const nested = (name: keyof HTMLElementTagNameMap, parts: Token[]) => {
        const child = el(name);
        append(child, parts, link);
        out.append(child);
      };
      switch (token.type) {
        case "space":
        case "def":
          break;
        case "html":
          out.append(token.text.replace(/<!--[\s\S]*?-->/g, ""));
          break;
        case "paragraph":
          nested("p", token.tokens ?? []);
          break;
        case "heading":
          nested((["h1", "h2", "h3", "h4", "h5", "h6"] as const)[token.depth - 1], token.tokens ?? []);
          break;
        case "strong":
        case "em":
        case "del":
        case "blockquote":
          nested(token.type, token.tokens ?? []);
          break;
        case "br":
        case "hr":
          out.append(el(token.type));
          break;
        case "code": {
          const pre = el("pre");
          pre.append(el("code", token.text));
          out.append(pre);
          break;
        }
        case "codespan":
          out.append(el("code", token.text));
          break;
        case "checkbox": {
          const check = el("input");
          check.type = "checkbox";
          check.checked = token.checked;
          check.disabled = true;
          check.setAttribute("aria-label", token.checked ? "已勾选" : "未勾选");
          out.append(check);
          break;
        }
        case "list": {
          const list = token.ordered ? el("ol") : el("ul");
          if (list instanceof HTMLOListElement && typeof token.start === "number") list.start = token.start;
          for (const item of token.items) {
            const row = el("li");
            append(row, item.tokens, link);
            list.append(row);
          }
          out.append(list);
          break;
        }
        case "table": {
          const wrap = el("div"),
            table = el("table");
          wrap.className = "md-table-wrap";
          const row = (cells: Tokens.TableCell[]) => {
            const tr = el("tr");
            for (const cell of cells) {
              const td = el(cell.header ? "th" : "td");
              if (cell.align) td.style.textAlign = cell.align;
              append(td, cell.tokens, link);
              tr.append(td);
            }
            return tr;
          };
          table.createTHead().append(row(token.header));
          const body = table.createTBody();
          for (const cells of token.rows) body.append(row(cells));
          wrap.append(table);
          out.append(wrap);
          break;
        }
        case "link":
        case "image": {
          const target = !link && href(token.href);
          const anchor = el("a");
          if (target) {
            anchor.href = target;
            anchor.rel = "noopener noreferrer";
            anchor.target = "_blank";
            if (token.title) anchor.title = token.title;
            out.append(anchor);
          }
          const parent = target ? anchor : out;
          if (token.type === "link") append(parent, token.tokens ?? [], true);
          else parent.append(token.text || "图片链接");
          break;
        }
        case "text":
        case "escape":
          if ("tokens" in token && token.tokens) append(out, token.tokens, link);
          else text(out, token.text, link);
          break;
        default:
          out.append(token.raw);
      }
    }
  };
  try {
    append(documentBody, marked.lexer(source, { gfm: true }));
  } catch {
    documentBody.replaceChildren(el("pre", source));
  }
  if (!documentBody.hasChildNodes()) documentBody.append(el("p", "（无正文内容）"));
  return documentBody;
}
