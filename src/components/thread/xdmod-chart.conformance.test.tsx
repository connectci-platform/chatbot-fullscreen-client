import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import type { Message } from "@langchain/langgraph-sdk";
import {
  MAX_SERIES,
  PALETTE,
  isChartWorthy,
  parsePayload,
} from "@connectci/xdmod-charts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chartViewsByMessage } from "@/lib/xdmod-chart";
import { ChartCaption, XdmodChart } from "./xdmod-chart";

/** The views the client builds from one get_chart_data result. */
function viewsOf(chart: unknown) {
  const messages = [
    { id: "h", type: "human", content: "q" },
    {
      id: "t",
      type: "tool",
      name: "get_chart_data",
      tool_call_id: "c",
      content: "text",
      artifact: { structured_content: { chart } },
    },
    { id: "a", type: "ai", content: "Here it is." },
  ] as unknown as Message[];
  return chartViewsByMessage(messages).get("a") ?? [];
}

// The package exposes only its entry point, so its shared fixtures are read
// from disk. Each one's `expected` is a payload every client must draw by the
// same rules.
const FIXTURES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../node_modules/@connectci/xdmod-charts/fixtures",
);
const fixtures = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({
    name: f,
    expected: JSON.parse(readFileSync(path.join(FIXTURES, f), "utf8"))
      .expected as unknown,
  }));

afterEach(cleanup);

const lines = (c: HTMLElement) => [
  ...c.querySelectorAll("path.recharts-line-curve"),
];
const rects = (c: HTMLElement) => [
  ...c.querySelectorAll(".recharts-bar-rectangle path"),
];
const num = (el: Element, attr: string) => Number(el.getAttribute(attr));

/** How many segments a line draws: one per neighbouring pair of values. */
const segments = (d: string | null) => d?.match(/L/g)?.length ?? 0;

describe("every shared fixture renders by the rules", () => {
  it("has fixtures to check", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)("$name", ({ expected }) => {
    const chart = parsePayload(expected);
    expect(chart).not.toBeNull();
    const views = viewsOf(expected);
    // A single value opens no chart; the text answer stands.
    expect(views).toHaveLength(chart && isChartWorthy(chart) ? 1 : 0);
    if (!chart || views.length === 0) return;

    const [view] = views;
    const { container } = render(<XdmodChart view={view} />);
    const drawn = new Set<string>();

    if (view.kind === "line") {
      expect(view.series.length).toBeLessThanOrEqual(MAX_SERIES);

      // A gap in an average stays a gap: the core never fills it.
      if (chart.measure.missing === "gap") {
        for (const s of view.series) {
          const source = chart.series?.find((o) => o.name === s.name);
          s.points.forEach((p, i) => {
            if (source?.points[i].value === null) expect(p.value).toBeNull();
          });
        }
      }

      // The line breaks at each null: a segment joins only two real values.
      // Solid and dashed pieces of one series share the point where they meet.
      const paths = lines(container);
      view.series.forEach((s, i) => {
        const mine = paths.filter((_, k) =>
          paths.length === view.series.length
            ? k === i
            : // With a dashed tail each series draws two paths, in order.
              Math.floor(k / 2) === i,
        );
        const pairs = s.points.filter(
          (p, k) => p.value !== null && s.points[k + 1]?.value != null,
        ).length;
        const drawnSegments = mine.reduce(
          (n, p) => n + segments(p.getAttribute("d")),
          0,
        );
        expect(drawnSegments, s.name).toBe(pairs);
        for (const p of mine) drawn.add(p.getAttribute("stroke")!);
      });
      expect(paths.length).toBeGreaterThanOrEqual(view.series.length);
    } else {
      const bars = rects(container);
      // Recharts draws nothing for a zero-width bar.
      expect(bars).toHaveLength(
        view.bars.filter((b) => b.value !== null && b.value !== 0).length,
      );

      // Bars start at zero: the edge they share is where the value axis's
      // "0" tick sits, not just any common baseline (a truncated axis would
      // also give bars one shared edge).
      const ranked = view.kind === "bar-ranked";
      const zeroTicks = [
        ...container.querySelectorAll(
          `.recharts-${ranked ? "x" : "y"}Axis-tick-labels .recharts-cartesian-axis-tick-value`,
        ),
      ].filter((t) => t.textContent === "0");
      expect(
        zeroTicks,
        "the value axis must have a 0 tick, so bars can be seen to start at zero",
      ).toHaveLength(1);
      const zero = num(zeroTicks[0], ranked ? "x" : "y");
      for (const b of bars) {
        const edge = ranked ? num(b, "x") : num(b, "y") + num(b, "height");
        expect(Math.abs(edge - zero)).toBeLessThanOrEqual(1);
      }

      // Ordered buckets keep the payload's order.
      if (view.kind === "bar-ordered") {
        expect(view.bars.map((b) => b.name)).toEqual(
          (chart.categories ?? []).map((c) => c.name),
        );
        const labels = [
          ...container.querySelectorAll(
            ".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value",
          ),
        ].map((t) => t.textContent);
        expect(labels).toEqual(
          view.bars.map((b) =>
            b.name.length > 18 ? `${b.name.slice(0, 17)}…` : b.name,
          ),
        );
      }
      for (const b of bars) drawn.add(b.getAttribute("fill")!);
    }

    // However many series, no more colours than the palette has, and all of
    // them the shared palette's.
    expect(drawn.size).toBeLessThanOrEqual(MAX_SERIES);
    for (const color of drawn) {
      expect(PALETTE.light).toContain(color);
    }
  });
});

describe("beyond the fixtures", () => {
  const timeseries = fixtures
    .map((f) => parsePayload(f.expected))
    .find((c) => c?.dataset_type === "timeseries" && isChartWorthy(c));

  it("draws no more series than the palette has colours", () => {
    expect(timeseries).toBeTruthy();
    const base = timeseries!;
    const template = base.series![0];
    const many = {
      ...base,
      series: Array.from({ length: MAX_SERIES + 2 }, (_, i) => ({
        ...template,
        name: `series-${String(i).padStart(2, "0")}`,
      })),
    };
    const [view] = viewsOf(many);
    const { container } = render(<XdmodChart view={view} />);
    const strokes = new Set(
      lines(container).map((p) => p.getAttribute("stroke")),
    );
    expect(view.series).toHaveLength(MAX_SERIES);
    expect(strokes.size).toBe(MAX_SERIES);
    for (const color of strokes) expect(PALETTE.light).toContain(color);
  });

  it("shows the payload's own warning text in the caption", () => {
    const chart = {
      ...timeseries!,
      warnings: [{ code: "mean-of-jobs", text: "A producer's own wording." }],
    };
    const [view] = viewsOf(chart);
    const { container } = render(
      <ChartCaption
        view={view}
        shown={view.series.length}
      />,
    );
    expect(container.textContent).toContain("A producer's own wording.");
  });

  it("keeps every caption line when two warnings share their text", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const same = { code: "mean-of-jobs", text: "The same words twice." };
    const [view] = viewsOf({ ...timeseries!, warnings: [same, { ...same }] });
    const { container } = render(
      <ChartCaption
        view={view}
        shown={view.series.length}
      />,
    );
    const hits = [...container.querySelectorAll("p")].filter(
      (p) => p.textContent === same.text,
    );
    expect(hits).toHaveLength(2);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});
