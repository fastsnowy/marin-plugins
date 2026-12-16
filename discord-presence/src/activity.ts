/** The parts of marin's `State` an activity is made from. */
export interface Watching {
  mode: string;
  title: string;
  service?: { name: string } | null;
  program?: { name: string; service: string; startAt?: string | null; durationMs?: number | null } | null;
  enrichment?: { work?: string | null; episode?: string | null } | null;
}

/** A Rich Presence activity, as `SET_ACTIVITY` takes it. */
export interface Activity {
  type: 3;
  status_display_type: 2;
  details: string;
  state?: string;
  timestamps?: { start: number; end?: number };
}

const MAX = 128;

/** Discord refuses texts shorter than 2 characters or longer than 128. */
function fit(text: string): string | undefined {
  const trimmed = text.normalize("NFKC").replace(/\s+/g, " ").trim();
  if ([...trimmed].length < 2) return undefined;
  return [...trimmed].length > MAX ? `${[...trimmed].slice(0, MAX - 1).join("")}…` : trimmed;
}

/** What to show while `state` plays: a live programme, shown as watching it; `null` for anything else. */
export function activityOf(state: Watching): Activity | null {
  if (state.mode !== "live") return null;
  const program = state.program;
  const work = state.enrichment?.work;
  const title = work
    ? [work, state.enrichment?.episode].filter(Boolean).join(" ")
    : (program?.name ?? state.title);
  const details = fit(title);
  if (!details) return null;
  const activity: Activity = { type: 3, status_display_type: 2, details };
  const channel = fit(state.service?.name ?? program?.service ?? "");
  if (channel) activity.state = channel;
  const start = program?.startAt ? Date.parse(program.startAt) : Number.NaN;
  if (Number.isFinite(start)) {
    activity.timestamps = { start };
    if (program?.durationMs) activity.timestamps.end = start + program.durationMs;
  }
  return activity;
}
