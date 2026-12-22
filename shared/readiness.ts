export const BLOCKING_TRIAGE_LABELS = ["needs-info", "needs-triage", "wontfix"] as const;

export function blockingTriageTags(tags: readonly string[]): string[] {
  return BLOCKING_TRIAGE_LABELS.filter((tag) => tags.includes(tag));
}

export interface ReadinessInput {
  open: boolean;
  uncertain: boolean;
  human: boolean;
  openBlockerCount: number;
  remainingChildCount: number;
  isMap: boolean;
  triageLabels: readonly string[];
}

export function isIssueReady(input: ReadinessInput): boolean {
  return (
    input.open &&
    !input.uncertain &&
    !input.human &&
    input.openBlockerCount === 0 &&
    input.remainingChildCount === 0 &&
    !input.isMap &&
    blockingTriageTags(input.triageLabels).length === 0
  );
}
