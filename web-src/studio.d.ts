import type { Platform } from "./types.js";
import type { Workroom, Dashboard } from "./workroom.js";

export function mountNavigation(props: ReturnType<Workroom["navigation"]>): void;
export function mountOverview(at: HTMLElement, props: Dashboard): void;
export function unmount(at: HTMLElement): void;
export interface PreviewRow {
  platform: Platform;
  repository: string;
  selected: boolean;
  iid: number;
  title: string;
  closed: boolean;
  open(): void;
}
export function mountPreviewIndex(at: HTMLElement, rows: PreviewRow[], query: string): void;
