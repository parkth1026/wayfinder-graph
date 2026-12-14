import { byId } from "./dom.js";
let stop = () => { };
let snapshot = () => { };
export function snapshotPosition() {
    snapshot();
}
export function releasePosition() {
    stop();
    snapshot = () => { };
    stop = () => { };
}
export function readerTop(reader) {
    return reader.mode === "full" ? window.scrollY : byId("readerScroll").scrollTop;
}
export function restoreReaderTop(reader, top) {
    if (reader.mode === "full")
        window.scrollTo(0, top);
    else
        byId("readerScroll").scrollTop = top;
}
export function trackPosition(reader) {
    releasePosition();
    if (reader.tab !== "body")
        return;
    const pane = byId("readerScroll");
    const text = pane.querySelector(".p-body-card .p-reader-copy");
    if (!text)
        return;
    const blocks = Array.from(text.children);
    const surface = reader.mode === "full" ? window : pane;
    const top = () => reader.mode === "full"
        ? document.querySelector(".reader-header").getBoundingClientRect().bottom
        : pane.getBoundingClientRect().top;
    let width = text.clientWidth, height = window.innerHeight;
    const capture = () => {
        if (reader.tab !== "body" || !text.isConnected || text.clientWidth !== width || innerHeight !== height)
            return;
        const y = readerTop(reader);
        reader.scrollTop = y;
        if (!y || !blocks.length || blocks[0].getBoundingClientRect().top > top() + 5) {
            reader.anchor = undefined;
            return;
        }
        const start = top();
        let low = 0, high = blocks.length - 1;
        while (low < high) {
            const mid = (low + high) >> 1;
            if (blocks[mid].getBoundingClientRect().top < start)
                low = mid + 1;
            else
                high = mid;
        }
        if (low && blocks[low].getBoundingClientRect().top > start + innerHeight * 0.55)
            low--;
        for (let i = low; i < Math.min(blocks.length, low + 5); i++) {
            if (blocks[i].getBoundingClientRect().top > start + innerHeight * 0.4)
                break;
            if (/^H[1-6]$/.test(blocks[i].tagName)) {
                low = i;
                break;
            }
        }
        const rect = blocks[low].getBoundingClientRect();
        const offset = rect.top - start;
        reader.anchor = { block: low, offset, ratio: offset / Math.max(1, rect.height) };
    };
    const restore = () => {
        const mark = reader.anchor;
        const block = mark && blocks[mark.block];
        if (block && mark) {
            const rect = block.getBoundingClientRect();
            const dy = mark.offset < -innerHeight * 0.55 ? mark.ratio * rect.height : mark.offset;
            restoreReaderTop(reader, readerTop(reader) + rect.top - top() - dy);
        }
        else
            restoreReaderTop(reader, reader.scrollTop);
        capture();
    };
    const resize = () => {
        if (!text.isConnected || (width === text.clientWidth && height === innerHeight))
            return;
        width = text.clientWidth;
        height = innerHeight;
        restore();
    };
    const observer = new ResizeObserver(resize);
    snapshot = capture;
    observer.observe(text);
    window.addEventListener("resize", resize);
    surface.addEventListener("scroll", capture, { passive: true });
    stop = () => {
        observer.disconnect();
        window.removeEventListener("resize", resize);
        surface.removeEventListener("scroll", capture);
    };
    restore();
}
