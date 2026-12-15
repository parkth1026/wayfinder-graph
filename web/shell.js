// Keyboard navigation keeps the same routes and click handlers as the visible controls.
export function wireQuickActions() {
    const dialog = document.querySelector("#quickActions");
    const input = dialog.querySelector("#actionQuery");
    const results = dialog.querySelector("#actionResults");
    const query = document.querySelector("#query");
    const commands = [
        ["查找事项", "#query"],
        ["切换到 Billboard · 项目列表", 'button[data-view="billboard"]'],
        ["切换到 Graph · 项目星图", 'button[data-view="graph"]'],
        ["更多筛选与排序", "#filtersButton"],
        ["清除全部筛选", "#clearFiltersBtn"],
        ["选择或添加项目", "#repository"],
        ["切换连接", "#connectionButton"],
        ["同步项目", "#syncButton"],
        ["显示设置与诊断", "#settingsButton"],
    ];
    function focusSearch() {
        query.focus();
        query.select();
    }
    function renderActions() {
        results.replaceChildren();
        const term = input.value.trim();
        const number = term.match(/^#?([1-9]\d*)$/);
        const choices = number
            ? [[`查找当前项目的 #${number[1]}`, "#query"]]
            : commands.filter(([label]) => label.toLowerCase().includes(term.toLowerCase()));
        for (const [label, selector] of choices) {
            const target = [...document.querySelectorAll(selector)].find(el => !el.matches(":disabled") && el.getClientRects().length && getComputedStyle(el).visibility === "visible");
            if (!target)
                continue;
            const action = document.createElement("button");
            action.textContent = label;
            action.onclick = () => {
                dialog.close();
                if (target !== query)
                    return target.click();
                focusSearch();
                if (number) {
                    query.value = "#" + number[1];
                    query.dispatchEvent(new Event("input", { bubbles: true }));
                }
            };
            results.append(action);
        }
        if (!results.children.length)
            results.textContent = "没有匹配的操作";
    }
    function open() {
        input.value = "";
        renderActions();
        dialog.showModal();
        input.focus();
    }
    document.querySelector("#actionsButton").addEventListener("click", open);
    input.oninput = renderActions;
    dialog.onkeydown = (event) => {
        if (event.isComposing)
            return;
        const buttons = Array.from(results.querySelectorAll("button"));
        if (event.key === "Enter" && event.target === input) {
            event.preventDefault();
            buttons[0]?.click();
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp")
            return;
        event.preventDefault();
        const currentIndex = document.activeElement instanceof HTMLButtonElement
            ? buttons.indexOf(document.activeElement)
            : -1;
        const next = currentIndex + (event.key === "ArrowDown" ? 1 : -1);
        (buttons[next] ?? input).focus();
    };
    document.addEventListener("keydown", (event) => {
        if (event.isComposing || event.defaultPrevented || document.querySelector("dialog[open]") ||
            event.altKey || event.shiftKey)
            return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
            event.preventDefault();
            open();
        }
        else if (event.key === "/" && !event.ctrlKey && !event.metaKey &&
            !(event.target instanceof Element && event.target.closest("input,select,textarea,[contenteditable]"))) {
            event.preventDefault();
            focusSearch();
        }
    });
}
