import type { Message } from "@langchain/langgraph-sdk";
import {
  DIMENSION_LABELS,
  formatDay,
  isChartWorthy,
  parsePayload,
  toView,
  type ChartPayload,
  type ChartView as CoreChartView,
} from "@connectci/xdmod-charts";

const CHART_TOOL = "get_chart_data";

/** The shared core's view, with the tool call it came from and the answer it sits under. */
export type ChartView = CoreChartView & {
  /** The get_chart_data tool call this came from. */
  key: string;
  /** The AI message that answered the turn; the chart belongs under it. */
  messageId: string;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

type Parsed = { chart: ChartPayload; worthy: boolean } | null;

/**
 * Parsed payloads by tool message. A streamed token replaces only the message
 * it belongs to, so every other message object, and its parse, carries over.
 */
const parsed = new WeakMap<Message, Parsed>();

/** The chart-worthy payload on a get_chart_data result, or null for anything else. */
function chartOf(message: Message): ChartPayload | null {
  if (message.type !== "tool" || message.name !== CHART_TOOL) return null;
  let hit = parsed.get(message);
  if (hit === undefined) {
    const artifact = (message as { artifact?: unknown }).artifact;
    const content = isRecord(artifact) ? artifact.structured_content : null;
    const chart = isRecord(content) ? parsePayload(content.chart) : null;
    hit = chart && { chart, worthy: isChartWorthy(chart) };
    parsed.set(message, hit);
  }
  return hit?.worthy ? hit.chart : null;
}

/** The browser's time zone, so a chart counted in another zone says so; undefined when unknown. */
function viewerZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Views by tool message and the AI message they sit under, so the same
 * message gives back the same view object and a memoized chart doesn't redraw.
 */
const viewCache = new WeakMap<Message, Map<string, ChartView>>();

function cachedView(
  source: Message,
  key: string,
  messageId: string,
  chart: ChartPayload,
): ChartView {
  let byMessage = viewCache.get(source);
  if (!byMessage) {
    byMessage = new Map();
    viewCache.set(source, byMessage);
  }
  let view = byMessage.get(messageId);
  if (!view) {
    const zone = viewerZone();
    view = {
      ...toView(chart, zone ? { viewerZone: zone } : {}),
      key,
      messageId,
    };
    byMessage.set(messageId, view);
  }
  return view;
}

/**
 * What `pick` finds in each assistant turn's tool results (the messages after
 * a human message up to the next one), in tool-call order, so when the model
 * fetches the answer and some context in parallel the answer comes first.
 * Keyed by the turn's final AI message; a turn still streaming is keyed by
 * the last AI message so far.
 */
export function resultsByTurn<T>(
  messages: Message[],
  pick: (message: Message) => T | null,
): Map<string, { source: Message; key: string; found: T }[]> {
  const results = new Map<
    string,
    { source: Message; key: string; found: T }[]
  >();
  let turn: Message[] = [];

  const flush = () => {
    let messageId: string | undefined;
    const callOrder = new Map<string, number>();
    const found: { source: Message; key: string; found: T }[] = [];
    for (const m of turn) {
      if (m.type === "ai") {
        if (m.id) messageId = m.id;
        for (const call of m.tool_calls ?? []) {
          if (call.id && !callOrder.has(call.id)) {
            callOrder.set(call.id, callOrder.size);
          }
        }
      }
      if (m.type !== "tool") continue;
      const hit = pick(m);
      if (hit !== null)
        found.push({ source: m, key: m.tool_call_id, found: hit });
    }
    if (found.length && messageId) {
      const order = (key: string) => callOrder.get(key) ?? Infinity;
      results.set(
        messageId,
        found
          .map((f, i) => ({ f, i }))
          .sort((a, b) => order(a.f.key) - order(b.f.key) || a.i - b.i)
          .map(({ f }) => f),
      );
    }
    turn = [];
  };

  for (const m of messages) {
    if (m.type === "human") flush();
    else turn.push(m);
  }
  flush();
  return results;
}

/**
 * Every chart-worthy get_chart_data result of each assistant turn, in
 * tool-call order (see resultsByTurn). Read from tool results the
 * conversation already holds, so charts come back when a thread is reopened.
 */
export function chartViewsByMessage(
  messages: Message[],
): Map<string, ChartView[]> {
  const views = new Map<string, ChartView[]>();
  for (const [id, found] of resultsByTurn(messages, chartOf)) {
    views.set(
      id,
      found.map((f) => cachedView(f.source, f.key, id, f.found)),
    );
  }
  return views;
}

/** Whether this is a get_chart_data result with a chart worth drawing. */
export const isChartResult = (message: Message): boolean =>
  chartOf(message) !== null;

/** A get_chart_data result's view under the answer `messageId`, or null. */
export function chartViewOf(
  message: Message,
  messageId: string,
): ChartView | null {
  const chart = chartOf(message);
  return chart && message.type === "tool"
    ? cachedView(message, message.tool_call_id, messageId, chart)
    : null;
}

/**
 * Whether the newest answer (the messages after the last human message) drew
 * a chart. A reloaded thread whose newest answer has none shouldn't reopen an
 * older answer's chart.
 */
export function latestAnswerHasChart(messages: Message[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.type === "human") return false;
    if (chartOf(m)) return true;
  }
  return false;
}

/** A filter note's value, short: 'resource "Delta" included …' is "Delta". */
function filterValue(note: string): string {
  const rest = note.replace(/^\S+\s+/, "");
  const quoted = /^"([^"]+)"/.exec(rest);
  return (quoted ? quoted[1] : rest).replace(
    / \(not checked against XDMoD's names\)$/,
    "",
  );
}

/**
 * A name for each of one answer's charts that tells them apart: the measure,
 * then whatever differs between charts of the same measure (filter, grouping,
 * range, period): "Wait Hours: Per Job · Delta".
 */
export function chartLabels(views: ChartView[]): Map<string, string> {
  const facets: ((v: ChartView) => string)[] = [
    (v) => v.caption.filters.map(filterValue).join(", ") || "all of ACCESS",
    // A group_by none chart has no grouping to name.
    (v) =>
      v.dimension === DIMENSION_LABELS.none
        ? "total"
        : `by ${v.dimension.toLowerCase()}`,
    (v) =>
      `${formatDay(v.caption.counted.start)} to ${formatDay(v.caption.counted.end)}`,
    (v) => (v.caption.unit ? `by ${v.caption.unit.toLowerCase()}` : "total"),
  ];
  const labels = new Map<string, string>();
  for (const v of views) {
    const same = views.filter((o) => o.title === v.title);
    const parts = facets
      .filter((f) => new Set(same.map(f)).size > 1)
      .map((f) => f(v));
    labels.set(v.key, [v.title, ...parts].join(" · "));
  }
  // Charts that still share a name (the same Delta chart twice) are numbered.
  const names = [...labels.values()];
  const seen = new Map<string, number>();
  for (const [key, name] of labels) {
    if (names.filter((n) => n === name).length < 2) continue;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    labels.set(key, `${name} · chart ${n}`);
  }
  return labels;
}

/** The charts from the newest turn that has any, in tool-call order. */
export function latestChartViews(messages: Message[]): ChartView[] {
  let latest: ChartView[] = [];
  for (const views of chartViewsByMessage(messages).values()) latest = views;
  return latest;
}
