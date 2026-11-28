import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Message } from "@langchain/langgraph-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { threadGet } from "@/lib/thread-attachments";
import { useStreamContext } from "@/providers/Stream";
import {
  ArtifactContent,
  ArtifactProvider,
  ArtifactTitle,
  useArtifactOpen,
} from "./artifact";
import { RegistrationPanel } from "./registration-panel";
import { SoftwareComparisonPanel } from "./software-comparison-panel";
import { XdmodChartPanel, showChart } from "./xdmod-chart-panel";
import { ChartTable, XdmodChart } from "./xdmod-chart";

vi.mock("@/providers/Stream", () => ({ useStreamContext: vi.fn() }));
vi.mock("@/lib/thread-attachments", () => ({ threadGet: vi.fn() }));

type Json = Record<string, unknown>;

function payload(over: Json = {}): Json {
  return {
    version: 1,
    realm: "Jobs",
    statistic: "total_cpu_hours",
    group_by: "none",
    dataset_type: "timeseries",
    unit: "Month",
    requested: { start: "2026-06-01", end: "2026-10-31" },
    counted: { start: "2026-06-01", end: "2026-10-31" },
    last_period_incomplete: false,
    measure: {
      label: "CPU Hours: Total",
      description: "Total CPU hours used by jobs.",
      kind: "total",
      missing: "gap",
    },
    dimension: { name: "none", ordered: false },
    filters: { notes: [] },
    series: [
      {
        name: "All",
        points: [
          { start: "2026-06-01", value: 10 },
          { start: "2026-07-01", value: 20 },
          { start: "2026-08-01", value: 15 },
          { start: "2026-09-01", value: 25 },
          { start: "2026-10-01", value: 30 },
        ],
      },
    ],
    has_more: false,
    ranked_by: "value",
    link: "https://xdmod.access-ci.org/#main_tab_panel:usage_explorer",
    source: "XDMoD",
    retrieved: "2026-11-09",
    ...over,
  };
}

function bars(over: Json = {}): Json {
  return payload({
    dataset_type: "aggregate",
    unit: undefined,
    series: undefined,
    group_by: "resource",
    dimension: { name: "resource", ordered: false },
    categories: [
      { name: "Bridges-2", value: 5 },
      { name: "Delta", value: 50 },
      { name: "Anvil", value: 20 },
    ],
    ...over,
  });
}

let ids = 0;
/** One question and its answer, with the chart tool result in between. */
function turn(p: Json, key = "call-1", answerId = `ai-${key}`): Message[] {
  ids++;
  return [
    { id: `h-${ids}`, type: "human", content: "q" },
    {
      id: `ai-pre-${key}`,
      type: "ai",
      content: "",
      tool_calls: [{ id: key, name: "get_chart_data", args: {} }],
    },
    {
      id: `tool-${key}`,
      type: "tool",
      name: "get_chart_data",
      tool_call_id: key,
      content: "text",
      artifact: { structured_content: { chart: p } },
    },
    { id: answerId, type: "ai", content: "Here it is." },
  ] as unknown as Message[];
}

/** One answer that charted two measures in parallel. */
function twoChartTurn(order: "in-order" | "reversed" = "in-order"): Message[] {
  const wait = payload({
    statistic: "avg_waitduration_hours",
    measure: {
      label: "Wait Hours: Per Job",
      description: "Average wait.",
      kind: "average",
      missing: "gap",
    },
  });
  const results = [
    {
      id: "tool-wait",
      type: "tool",
      name: "get_chart_data",
      tool_call_id: "wait",
      content: "text",
      artifact: { structured_content: { chart: wait } },
    },
    {
      id: "tool-jobs",
      type: "tool",
      name: "get_chart_data",
      tool_call_id: "jobs",
      content: "text",
      artifact: {
        structured_content: {
          chart: bars({
            statistic: "job_count",
            measure: {
              label: "Number of Jobs Ended",
              description: "Jobs that ended.",
              kind: "total",
              missing: "zero",
            },
          }),
        },
      },
    },
  ];
  if (order === "reversed") results.reverse();
  return [
    { id: "h-two", type: "human", content: "Wait time on Delta?" },
    {
      id: "ai-pre-two",
      type: "ai",
      content: "",
      tool_calls: [
        { id: "wait", name: "get_chart_data", args: {} },
        { id: "jobs", name: "get_chart_data", args: {} },
      ],
    },
    ...results,
    { id: "ai-two", type: "ai", content: "Wait time went up." },
  ] as unknown as Message[];
}

function Slots() {
  const [open, close] = useArtifactOpen();
  return (
    <>
      <p>{open ? "panel open" : "panel closed"}</p>
      <button
        type="button"
        onClick={close}
      >
        close
      </button>
      <ArtifactTitle />
      <ArtifactContent />
    </>
  );
}

const stream = vi.mocked(useStreamContext);
const useMessages = (messages: Message[], isLoading = false) =>
  stream.mockReturnValue({
    messages,
    isLoading,
    apiUrl: "http://agent.test",
    threadId: "thread-1",
  } as never);

function tree(onAsk: (text: string) => void = () => {}, awaitingCheck = false) {
  return (
    <ArtifactProvider>
      <Slots />
      {/* First, so winning the panel can't depend on mounting last. */}
      <XdmodChartPanel
        onAsk={onAsk}
        awaitingCheck={awaitingCheck}
      />
      <RegistrationPanel onConfirm={() => {}} />
      <SoftwareComparisonPanel />
    </ArtifactProvider>
  );
}

const solidLines = (c: HTMLElement) =>
  [...c.querySelectorAll("path.recharts-line-curve")].filter(
    (p) => !p.getAttribute("stroke-dasharray"),
  );
const dashedLines = (c: HTMLElement) =>
  [...c.querySelectorAll("path.recharts-line-curve")].filter((p) =>
    p.getAttribute("stroke-dasharray"),
  );
const ticks = (c: HTMLElement, axis: "x" | "y") =>
  [
    ...c.querySelectorAll(
      `.recharts-${axis}Axis-tick-labels .recharts-cartesian-axis-tick-value`,
    ),
  ].map((t) => t.textContent);

/** A window this wide, for the min-width media queries the app asks about. */
function setViewport(width: number) {
  window.matchMedia = ((query: string) => {
    const min = /\(min-width:\s*(\d+)px\)/.exec(query);
    return {
      matches: min ? width >= Number(min[1]) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  }) as unknown as typeof window.matchMedia;
}

describe("XdmodChartPanel on narrow and wide layouts", () => {
  afterEach(() => setViewport(1280));

  it("a chart arriving on a narrow layout doesn't open the panel, and the chip opens it", () => {
    setViewport(800);
    useMessages(turn(payload(), "only"));
    render(
      <>
        <button
          type="button"
          data-chart-key="only"
          onClick={() => showChart("only")}
        >
          Show chart
        </button>
        {tree()}
      </>,
    );
    expect(screen.getByText("panel closed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show chart" }));
    expect(screen.getByText("panel open")).toBeTruthy();
  });

  it("a chart arriving on a wide layout opens the panel", () => {
    setViewport(1024);
    useMessages(turn(payload(), "only"));
    render(tree());
    expect(screen.getByText("panel open")).toBeTruthy();
  });

  it("on a narrow layout the arrival is announced once", () => {
    setViewport(800);
    const first = turn(payload(), "c1");
    useMessages(first);
    const { rerender } = render(tree());
    const region = () => document.querySelector("[aria-live='polite']");
    expect(region()?.textContent).toBe("Chart ready: CPU Hours: Total");
    rerender(tree());
    expect(region()?.textContent).toBe("Chart ready: CPU Hours: Total");
    expect(document.querySelectorAll("[aria-live='polite']")).toHaveLength(1);
  });

  it("says nothing on a wide layout, where the panel opens beside the answer", () => {
    setViewport(1280);
    useMessages(turn(payload(), "only"));
    render(tree());
    expect(document.querySelector("[aria-live='polite']")?.textContent).toBe(
      "",
    );
  });
});

describe("XdmodChartPanel", () => {
  it("shows nothing without a chart", () => {
    useMessages([]);
    render(tree());
    expect(screen.getByText("panel closed")).toBeTruthy();
    expect(document.querySelector("svg.recharts-surface")).toBeNull();
  });

  it("opens for the latest chart and replaces it when a newer one arrives", () => {
    const first = turn(payload(), "c1");
    useMessages(first);
    const { rerender } = render(tree());
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(
      screen.getByText("CPU Hours: Total: Total CPU hours used by jobs."),
    ).toBeTruthy();

    useMessages([
      ...first,
      ...turn(
        payload({
          measure: {
            label: "Wait Hours: Per Job",
            description: "Average wait.",
            kind: "average",
            missing: "gap",
          },
          statistic: "avg_waitduration_hours",
        }),
        "c2",
      ),
    ]);
    rerender(tree());
    expect(screen.getByText("Wait Hours: Per Job: Average wait.")).toBeTruthy();
    expect(screen.queryByText(/Total CPU hours used by jobs/)).toBeNull();
  });

  it("shows the answer's first chart and switches to the others", () => {
    // The context call finished first; tool-call order still wins.
    useMessages(twoChartTurn("reversed"));
    const { container } = render(tree());
    expect(screen.getByText("Wait Hours: Per Job: Average wait.")).toBeTruthy();

    const switcher = screen.getByRole("group", {
      name: "Charts in this answer",
    });
    const buttons = within(switcher).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Wait Hours: Per Job",
      "Number of Jobs Ended",
    ]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
    ]);

    fireEvent.click(buttons[1]);
    expect(
      screen.getByText("Number of Jobs Ended: Jobs that ended."),
    ).toBeTruthy();
    expect(ticks(container, "y")).toEqual(["Delta", "Anvil", "Bridges-2"]);
    expect(
      within(switcher)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-pressed")),
    ).toEqual(["false", "true"]);
  });

  it("names charts of the same measure by what tells them apart", () => {
    const wait = (notes: string[]) =>
      payload({
        statistic: "avg_waitduration_hours",
        measure: {
          label: "Wait Hours: Per Job",
          description: "Average wait.",
          kind: "average",
          missing: "gap",
        },
        filters: { notes },
        link: null,
      });
    const messages = [
      { id: "h-w", type: "human", content: "Delta vs Anvil?" },
      {
        id: "ai-pre-w",
        type: "ai",
        content: "",
        tool_calls: [
          { id: "delta", name: "get_chart_data", args: {} },
          { id: "anvil", name: "get_chart_data", args: {} },
        ],
      },
      ...[
        ["delta", ['resource "Delta" included NCSA DELTA CPU, NCSA DELTA GPU']],
        ["anvil", ["resource Purdue Anvil CPU"]],
      ].map(([key, notes]) => ({
        id: `tool-${key}`,
        type: "tool",
        name: "get_chart_data",
        tool_call_id: key,
        content: "text",
        artifact: {
          structured_content: { chart: wait(notes as string[]) },
        },
      })),
      { id: "ai-w", type: "ai", content: "Here." },
    ] as unknown as Message[];
    useMessages(messages);
    render(tree());
    const switcher = screen.getByRole("group", {
      name: "Charts in this answer",
    });
    expect(
      within(switcher)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([
      "Wait Hours: Per Job · Delta",
      "Wait Hours: Per Job · Purdue Anvil CPU",
    ]);
    // The panel's title and caption say which one is showing.
    expect(screen.getAllByText("Wait Hours: Per Job · Delta").length).toBe(2);
    expect(
      screen.getByText(
        'Filtered to resource "Delta" included NCSA DELTA CPU, NCSA DELTA GPU',
      ),
    ).toBeTruthy();
    fireEvent.click(within(switcher).getAllByRole("button")[1]);
    expect(
      screen.getByText("Filtered to resource Purdue Anvil CPU"),
    ).toBeTruthy();
  });

  it("gives focus back to the chip that opened it when it closes", () => {
    const older = turn(bars(), "old");
    useMessages([...older, ...turn(payload(), "new")]);
    render(
      <>
        <button
          type="button"
          data-chart-key="old"
          onClick={() => showChart("old")}
        >
          Show chart old
        </button>
        <button
          type="button"
          data-chart-key="new"
        >
          Show chart new
        </button>
        {tree()}
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    const chip = screen.getByRole("button", { name: "Show chart old" });
    chip.focus();
    act(() => chip.click());
    expect(screen.getByText("panel open")).toBeTruthy();
    screen.getByRole("button", { name: "close" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(document.activeElement).toBe(chip);
  });

  it("gives focus to the answer's chip when it opened on its own", () => {
    useMessages(turn(payload(), "only"));
    render(
      <>
        <button
          type="button"
          data-chart-key="only"
        >
          Show chart
        </button>
        {tree()}
      </>,
    );
    expect(screen.getByText("panel open")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Show chart" }),
    );
  });

  it("on reload, stays closed when the newest answer drew no chart", () => {
    useMessages([
      ...turn(payload(), "old"),
      { id: "h-late", type: "human", content: "thanks" },
      { id: "ai-late", type: "ai", content: "You're welcome." },
    ] as Message[]);
    render(tree());
    expect(screen.getByText("panel closed")).toBeTruthy();
    // The older chart still opens when asked.
    act(() => showChart("old"));
    expect(screen.getByText("panel open")).toBeTruthy();
  });

  it("reads the chart as one summarized image, not a tab stop", () => {
    useMessages(turn(payload()));
    const { container } = render(tree());
    const image = screen.getByRole("img", {
      name: "Line chart of CPU Hours: Total, 1 series, Jun 1, 2026 to Oct 31, 2026. The Table view lists the values.",
    });
    expect(image.querySelector("svg.recharts-surface")).toBeTruthy();
    expect(container.querySelector("svg[tabindex]")).toBeNull();
  });

  it("has no switcher for a single chart", () => {
    useMessages(turn(payload()));
    render(tree());
    expect(
      screen.queryByRole("group", { name: "Charts in this answer" }),
    ).toBeNull();
  });

  it("reopens an earlier two-chart answer on its first chart", () => {
    useMessages([...twoChartTurn(), ...turn(payload(), "later")]);
    render(tree());
    expect(
      screen.queryByRole("group", { name: "Charts in this answer" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "close" }));

    act(() => showChart("wait"));
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(screen.getByText("Wait Hours: Per Job: Average wait.")).toBeTruthy();
    expect(
      screen.getByRole("group", { name: "Charts in this answer" }),
    ).toBeTruthy();
  });

  it("keeps the picked chart while the answer finishes streaming", () => {
    const messages = twoChartTurn();
    useMessages(messages.slice(0, -1), true);
    const { rerender } = render(tree());
    fireEvent.click(
      screen.getByRole("button", { name: "Number of Jobs Ended" }),
    );

    useMessages(messages, false);
    rerender(tree());
    expect(
      screen.getByText("Number of Jobs Ended: Jobs that ended."),
    ).toBeTruthy();
  });

  it("draws one line per series with a legend", () => {
    const series = ["Delta", "Anvil"].map((name, i) => ({
      name,
      points: [
        { start: "2026-08-01", value: 10 + i },
        { start: "2026-09-01", value: 20 + i },
      ],
    }));
    useMessages(turn(payload({ series })));
    const { container } = render(tree());

    expect(solidLines(container)).toHaveLength(2);
    expect(dashedLines(container)).toHaveLength(0);
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Delta", "Anvil"]);
  });

  it("has no legend for a single series", () => {
    useMessages(turn(payload()));
    render(tree());
    expect(screen.queryByRole("list", { name: "Legend" })).toBeNull();
  });

  it("draws an incomplete last period dashed", () => {
    useMessages(turn(payload({ last_period_incomplete: true })));
    const { container } = render(tree());

    const [dashed] = dashedLines(container);
    expect(dashed).toBeTruthy();
    // Only the last segment: two points.
    expect(dashed.getAttribute("d")).toMatch(/^M[\d.,]+L[\d.,]+$/);
    expect(dashed.getAttribute("stroke")).toBe(
      solidLines(container)[0].getAttribute("stroke"),
    );
  });

  it("draws the line into a partial data_through month dashed", () => {
    useMessages(
      turn(
        payload({
          counted: { start: "2026-06-01", end: "2026-11-08" },
          data_through: "2026-10-01",
          last_data_period_partial: true,
          series: [
            {
              name: "All",
              points: [
                { start: "2026-06-01", value: 10 },
                { start: "2026-07-01", value: 20 },
                { start: "2026-08-01", value: 15 },
                { start: "2026-09-01", value: 25 },
                { start: "2026-10-01", value: 1 },
                { start: "2026-11-01", value: null },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    const [dashed] = dashedLines(container);
    expect(dashed.getAttribute("d")).toMatch(/^M[\d.,]+L[\d.,]+$/);
    // The solid line stops at September: four points, three segments.
    expect(
      solidLines(container)[0].getAttribute("d")?.match(/L/g),
    ).toHaveLength(3);
    expect(
      screen.getByText(
        "XDMoD has no data after Oct 2026, so Oct 2026 may be partial.",
      ),
    ).toBeTruthy();
  });

  it("dashes into the month that contains a mid-month data_through", () => {
    useMessages(
      turn(
        payload({
          counted: { start: "2026-06-01", end: "2026-11-08" },
          data_through: "2026-10-19",
          data_through_precision: "day",
          last_data_period_partial: true,
          series: [
            {
              name: "All",
              points: [
                { start: "2026-06-01", value: 10 },
                { start: "2026-07-01", value: 20 },
                { start: "2026-08-01", value: 15 },
                { start: "2026-09-01", value: 25 },
                { start: "2026-10-01", value: 12 },
                { start: "2026-11-01", value: null },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    expect(dashedLines(container)[0].getAttribute("d")).toMatch(
      /^M[\d.,]+L[\d.,]+$/,
    );
    expect(
      solidLines(container)[0].getAttribute("d")?.match(/L/g),
    ).toHaveLength(3);
    expect(
      screen.getByText(
        "XDMoD has data through Oct 19, 2026, so Oct 2026 may be partial.",
      ),
    ).toBeTruthy();
  });

  it("dashes into the quarter that contains a mid-quarter data_through", () => {
    useMessages(
      turn(
        payload({
          unit: "Quarter",
          counted: { start: "2026-01-01", end: "2026-12-31" },
          data_through: "2026-08-15",
          data_through_precision: "day",
          last_data_period_partial: true,
          series: [
            {
              name: "All",
              points: [
                { start: "2026-01-01", value: 10 },
                { start: "2026-04-01", value: 20 },
                { start: "2026-07-01", value: 8 },
                { start: "2026-10-01", value: null },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    expect(dashedLines(container)).toHaveLength(1);
    expect(
      solidLines(container)[0].getAttribute("d")?.match(/L/g),
    ).toHaveLength(1);
    expect(
      screen.getByText(
        "XDMoD has data through Aug 15, 2026, so Q3 2026 may be partial.",
      ),
    ).toBeTruthy();
  });

  it("names a partial day by its date", () => {
    const days = ["2026-09-28", "2026-09-29", "2026-09-30", "2026-10-01"];
    useMessages(
      turn(
        payload({
          unit: "Day",
          counted: { start: "2026-09-28", end: "2026-10-05" },
          data_through: "2026-10-01",
          last_data_period_partial: true,
          series: [
            {
              name: "All",
              points: days.map((start, i) => ({ start, value: 5 + i })),
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    expect(dashedLines(container)).toHaveLength(1);
    expect(
      screen.getByText(
        "XDMoD has data through Oct 1, 2026, so Oct 1, 2026 may be partial.",
      ),
    ).toBeTruthy();
  });

  it("draws no partial dashes without the flag", () => {
    useMessages(
      turn(
        payload({
          counted: { start: "2026-06-01", end: "2026-11-08" },
          data_through: "2026-10-01",
          data_through_precision: "day",
        }),
      ),
    );
    const { container } = render(tree());
    expect(dashedLines(container)).toHaveLength(0);
    expect(
      screen.getByText("XDMoD has data through Oct 1, 2026."),
    ).toBeTruthy();
    expect(screen.queryByText(/may be partial/)).toBeNull();
  });

  it("draws nothing after the data_through point", () => {
    useMessages(
      turn(
        payload({
          measure: {
            label: "Number of Jobs Ended",
            description: "Jobs that ended.",
            kind: "total",
            missing: "zero",
          },
          statistic: "job_count",
          counted: { start: "2026-06-01", end: "2026-11-08" },
          data_through: "2026-09-01",
          series: [
            {
              name: "All",
              points: [
                { start: "2026-06-01", value: 10 },
                { start: "2026-07-01", value: 20 },
                { start: "2026-08-01", value: 15 },
                { start: "2026-09-01", value: 25 },
                { start: "2026-10-01", value: null },
                { start: "2026-11-01", value: null },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    const [line] = solidLines(container);
    // One run, June to September: three segments, nothing dropping to zero.
    expect(line.getAttribute("d")?.match(/M/g)).toHaveLength(1);
    expect(line.getAttribute("d")?.match(/L/g)).toHaveLength(3);
  });

  it("leaves a gap where a value is missing", () => {
    useMessages(
      turn(
        payload({
          series: [
            {
              name: "All",
              points: [
                { start: "2026-06-01", value: 10 },
                { start: "2026-07-01", value: 20 },
                { start: "2026-08-01", value: null },
                { start: "2026-09-01", value: 25 },
                { start: "2026-10-01", value: 30 },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    const d = solidLines(container)[0].getAttribute("d") ?? "";
    expect(d.match(/M/g)).toHaveLength(2);
  });

  it("still draws the newest value when the period before it is missing", () => {
    useMessages(
      turn(
        payload({
          last_period_incomplete: true,
          series: [
            {
              name: "All",
              points: [
                { start: "2026-06-01", value: 10 },
                { start: "2026-07-01", value: 20 },
                { start: "2026-08-01", value: 15 },
                { start: "2026-09-01", value: null },
                { start: "2026-10-01", value: 30 },
              ],
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    const stroke = solidLines(container)[0].getAttribute("stroke");
    const dots = [...container.querySelectorAll("circle")].filter(
      (c) => c.getAttribute("fill") === stroke,
    );
    expect(dots).toHaveLength(1);
  });

  it("draws ranked bars across, biggest first", () => {
    useMessages(turn(bars()));
    const { container } = render(tree());
    expect(ticks(container, "y")).toEqual(["Delta", "Anvil", "Bridges-2"]);
    expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(
      3,
    );
  });

  it("draws ordered bars upright, in the payload's order", () => {
    useMessages(
      turn(
        bars({
          group_by: "jobsize",
          dimension: { name: "jobsize", ordered: true },
          categories: [
            { name: "1 - 16", value: 5 },
            { name: "17 - 64", value: 50 },
            { name: "65+", value: 20 },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    expect(ticks(container, "x")).toEqual(["1 - 16", "17 - 64", "65+"]);
  });

  it("captions the chart with what was counted and its caveats", () => {
    useMessages(
      turn(
        payload({
          statistic: "avg_waitduration_hours",
          last_period_incomplete: true,
          has_more: true,
          filters: { notes: ["Resource is Delta", "Queue is gpu"] },
        }),
      ),
    );
    render(tree());
    for (const text of [
      "CPU Hours: Total: Total CPU hours used by jobs.",
      "Jun 1, 2026 to Oct 31, 2026, by month",
      "Filtered to Resource is Delta; Queue is gpu",
      "Showing the top 1; XDMoD has more.",
      "The last period is still in progress.",
      "Jobs still waiting aren't counted, and the last few days may be incomplete.",
      "This is an average per job, so a few long jobs can pull it up.",
      "Source: XDMoD, retrieved Nov 9, 2026",
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it("says where XDMoD's data stops when it's before the range ends", () => {
    useMessages(
      turn(
        payload({ data_through: "2026-10-01", data_through_precision: "day" }),
      ),
    );
    const { unmount } = render(tree());
    expect(
      screen.getByText("XDMoD has data through Oct 1, 2026."),
    ).toBeTruthy();
    unmount();

    // A month start isn't where the data stops: October may be full.
    useMessages(
      turn(
        payload({
          data_through: "2026-10-01",
          data_through_precision: "period",
        }),
      ),
    );
    const second = render(tree());
    expect(
      screen.queryByText(/XDMoD has (data through|no data after)/),
    ).toBeNull();
    second.unmount();

    useMessages(turn(payload()));
    render(tree());
    expect(screen.queryByText(/has data through/)).toBeNull();
  });

  it("gives an aggregate the recent-data warning and where its data stops", () => {
    useMessages(
      turn(
        bars({
          group_by: "fieldofscience",
          dimension: { name: "fieldofscience", ordered: false },
          requested: { start: "2026-01-01", end: "2026-11-09" },
          counted: { start: "2026-01-01", end: "2026-11-09" },
          last_period_incomplete: true,
          data_through: "2026-10-01",
          data_through_precision: "day",
        }),
      ),
    );
    render(tree());
    for (const text of [
      "XDMoD has data through Oct 1, 2026.",
      "The range runs to today, so it's still in progress.",
      "Jobs still waiting aren't counted, and the last few days may be incomplete.",
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
  });

  it("doesn't draw a series as dropping to 0 after its own data ends", () => {
    const day = (d: number) => `2026-10-${String(d).padStart(2, "0")}`;
    useMessages(
      turn(
        payload({
          unit: "Day",
          measure: {
            label: "Number of Jobs Ended",
            description: "Jobs.",
            kind: "total",
            missing: "zero",
          },
          group_by: "resource",
          dimension: { name: "resource", ordered: false },
          counted: { start: day(18), end: day(21) },
          data_through: day(21),
          data_through_precision: "day",
          series: [
            {
              name: "Anvil",
              points: [18, 19, 20, 21].map((d) => ({
                start: day(d),
                value: d <= 19 ? 5 : null,
              })),
            },
            {
              name: "Delta",
              points: [18, 19, 20, 21].map((d) => ({
                start: day(d),
                value: 7,
              })),
            },
            {
              name: "Empty",
              points: [18, 19, 20, 21].map((d) => ({
                start: day(d),
                value: null,
              })),
            },
          ],
        }),
      ),
    );
    const { container } = render(tree());
    // Anvil's line has two points (one segment), not four.
    const [anvil] = solidLines(container);
    expect(anvil.getAttribute("d")?.match(/L/g)).toHaveLength(1);
    const legend = screen.getByRole("list", { name: "Legend" });
    expect(within(legend).queryByText("Empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const table = screen.getByRole("table");
    expect(within(table).getAllByText("—")).toHaveLength(2);
    expect(within(table).queryByText("0")).toBeNull();
  });

  it("draws at most eight series and says how many there were", () => {
    const series = Array.from({ length: 12 }, (_, i) => ({
      name: `R${String(i).padStart(2, "0")}`,
      points: [
        { start: "2026-06-01", value: 12 - i },
        { start: "2026-07-01", value: 12 - i },
      ],
    }));
    useMessages(
      turn(
        payload({
          group_by: "resource",
          dimension: { name: "resource", ordered: false },
          series,
        }),
      ),
    );
    const { container } = render(tree());
    expect(solidLines(container)).toHaveLength(8);
    expect(screen.getByText("Showing the top 8 of 12 resources.")).toBeTruthy();
  });

  it("says how many XDMoD left out when it says", () => {
    useMessages(
      turn(
        bars({
          group_by: "fieldofscience",
          dimension: { name: "fieldofscience", ordered: false },
          has_more: true,
          others_count: 38,
        }),
      ),
    );
    const { unmount } = render(tree());
    expect(
      screen.getByText("Showing the top 3 of 41 fields of science."),
    ).toBeTruthy();
    unmount();

    useMessages(
      turn(
        bars({
          group_by: "jobsize",
          dimension: { name: "jobsize", ordered: true },
          has_more: true,
          others_count: 2,
        }),
      ),
    );
    render(tree());
    expect(screen.getByText("Showing 3 of 5 buckets.")).toBeTruthy();
  });

  it("shows a small average without rounding it to 0", () => {
    useMessages(
      turn(
        bars({
          statistic: "avg_waitduration_hours",
          categories: [
            { name: "Delta", value: 0.004 },
            { name: "Anvil", value: 1234.567 },
          ],
        }),
      ),
    );
    render(tree());
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const table = screen.getByRole("table");
    expect(within(table).getByText("0.004")).toBeTruthy();
    expect(within(table).getByText("1,234.57")).toBeTruthy();
  });

  it("redraws the chart only when its view changes", () => {
    // The views are cached per tool message, so memo skips a streamed token.
    const memoType = Symbol.for("react.memo");
    expect((XdmodChart as unknown as { $$typeof: symbol }).$$typeof).toBe(
      memoType,
    );
    expect((ChartTable as unknown as { $$typeof: symbol }).$$typeof).toBe(
      memoType,
    );
  });

  it("opens a filtered chart that has no XDMoD link", () => {
    useMessages(
      turn(
        payload({
          link: null,
          filters: { notes: ["Resource is Delta"] },
        }),
      ),
    );
    render(tree());
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(screen.getByText("Filtered to Resource is Delta")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /XDMoD/ })).toBeNull();
    expect(screen.queryByText(/default dates/)).toBeNull();
  });

  it("links to XDMoD only over https", () => {
    useMessages(turn(payload({ link: "javascript:alert(1)" })));
    render(tree());
    expect(
      screen.queryByRole("link", { name: "Explore this measure in XDMoD" }),
    ).toBeNull();
    expect(
      screen.getByText("Source: XDMoD, retrieved Nov 9, 2026"),
    ).toBeTruthy();
  });

  it("warns that CPU hours aren't comparable across resources", () => {
    useMessages(turn(bars()));
    render(tree());
    expect(
      screen.getByText(
        "CPU hours don't allow for each resource's compute power per core, so they aren't comparable across resources. ACE measures are.",
      ),
    ).toBeTruthy();
  });

  it("shows the same numbers as a table, one row per period", () => {
    const series = [
      {
        name: "Delta",
        points: [
          { start: "2026-08-01", value: 1234.5 },
          { start: "2026-09-01", value: null },
        ],
      },
      {
        name: "Anvil",
        points: [
          { start: "2026-08-01", value: 3 },
          { start: "2026-09-01", value: 4 },
        ],
      },
    ];
    useMessages(turn(payload({ series })));
    render(tree());

    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const table = screen.getByRole("table");
    const rows = within(table)
      .getAllByRole("row")
      .map((r) => [...r.querySelectorAll("th, td")].map((c) => c.textContent));
    expect(rows).toEqual([
      ["Month", "Delta", "Anvil"],
      ["Aug 2026", "1,234.5", "3"],
      ["Sep 2026", "—", "4"],
    ]);
  });

  it("keeps the table from shrinking in the scrolling panel", () => {
    useMessages(turn(bars()));
    render(tree());
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(
      screen.getByRole("region", { name: "Chart data" }).className,
    ).toContain("shrink-0");
  });

  it("shows bars as a table, one row per bar", () => {
    useMessages(turn(bars()));
    render(tree());
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    const rows = within(screen.getByRole("table"))
      .getAllByRole("row")
      .map((r) => r.textContent);
    expect(rows).toEqual([
      "ResourceCPU Hours: Total",
      "Delta50",
      "Anvil20",
      "Bridges-25",
    ]);
  });

  it("offers the answer's suggested questions and asks one as if typed", () => {
    const onAsk = vi.fn();
    const messages = turn(payload());
    messages[3] = {
      ...messages[3],
      additional_kwargs: {
        suggested_questions: [
          "How does this compare to last year?",
          "Which resources used the most?",
        ],
      },
    } as Message;
    useMessages(messages);
    render(tree(onAsk));
    const next = screen.getByRole("region", { name: "Ask next" });
    expect(within(next).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(
      within(next).getByRole("button", {
        name: "Which resources used the most?",
      }),
    );
    expect(onAsk).toHaveBeenCalledWith("Which resources used the most?");
  });

  it("sends nothing while the Turnstile check is showing", () => {
    const onAsk = vi.fn();
    const messages = turn(payload());
    messages[3] = {
      ...messages[3],
      additional_kwargs: { suggested_questions: ["What about Delta?"] },
    } as Message;
    useMessages(messages);
    render(tree(onAsk, true));
    const button = screen.getByRole("button", { name: "What about Delta?" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(onAsk).not.toHaveBeenCalled();
  });

  it("has no Ask next when the answer suggests nothing", () => {
    useMessages(turn(payload({ unit: "Day" })));
    render(tree());
    expect(document.querySelector("svg.recharts-surface")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Ask next" })).toBeNull();
    expect(screen.queryByText("Ask next")).toBeNull();
  });

  it("shows the suggestions of the answer that drew the picked chart", () => {
    const older = turn(payload(), "old");
    older[3] = {
      ...older[3],
      additional_kwargs: { suggested_questions: ["Older question?"] },
    } as Message;
    const newer = turn(bars(), "new");
    newer[3] = {
      ...newer[3],
      additional_kwargs: { suggested_questions: ["Newer question?"] },
    } as Message;
    useMessages([...older, ...newer]);
    render(tree());
    expect(
      screen.getByRole("button", { name: "Newer question?" }),
    ).toBeTruthy();
    act(() => showChart("old"));
    expect(
      screen.getByRole("button", { name: "Older question?" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Newer question?" }),
    ).toBeNull();
  });

  it("links to the measure in XDMoD in a new tab, saying its dates differ", () => {
    useMessages(turn(payload()));
    render(tree());
    expect(screen.queryByText(/Open in XDMoD/)).toBeNull();
    const link = screen.getByRole("link", {
      name: "Explore this measure in XDMoD",
    });
    expect(link.parentElement?.textContent).toContain(
      "Explore this measure in XDMoD (opens with XDMoD's default dates)",
    );
    expect(link.getAttribute("href")).toBe(
      "https://xdmod.access-ci.org/#main_tab_panel:usage_explorer",
    );
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("keeps the table open while the answer finishes streaming", () => {
    const [h, pre, tool] = turn(payload(), "c1");
    useMessages([h, pre, tool], true);
    const { rerender } = render(tree());
    fireEvent.click(screen.getByRole("button", { name: "Table" }));

    useMessages(
      [h, pre, tool, { id: "final", type: "ai", content: "Done." } as Message],
      false,
    );
    rerender(tree());
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("shows an earlier chart when asked", () => {
    const older = turn(bars(), "old");
    useMessages([...older, ...turn(payload(), "new")]);
    const { container } = render(tree());
    fireEvent.click(screen.getByRole("button", { name: "close" }));
    expect(screen.getByText("panel closed")).toBeTruthy();

    act(() => showChart("old"));
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(ticks(container, "y")).toEqual(["Delta", "Anvil", "Bridges-2"]);
  });

  const registration = [
    {
      type: "tool",
      name: "register_for_event",
      tool_call_id: "reg",
      content: JSON.stringify({ status: "preview", data: {} }),
    },
  ] as Message[];
  const comparisonResult = [
    {
      type: "tool",
      name: "compare_software_availability",
      tool_call_id: "cmp",
      content: JSON.stringify({
        requested_software: ["gromacs"],
        requested_resources: ["delta"],
        all_resources_found: ["delta"],
        comparison: [
          {
            software: "gromacs",
            found: true,
            available_on: ["delta"],
            resource_count: 1,
          },
        ],
      }),
    },
  ] as Message[];

  it("takes the panel on reload when the chart is newer than a registration", () => {
    useMessages([...registration, ...turn(payload())]);
    render(tree());
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(
      screen.getByText("CPU Hours: Total: Total CPU hours used by jobs."),
    ).toBeTruthy();
    expect(screen.queryByText("Not registered yet")).toBeNull();
  });

  it("takes the panel on reload when the chart is newer than a comparison", () => {
    useMessages([...comparisonResult, ...turn(payload())]);
    render(tree());
    expect(
      screen.getByText("CPU Hours: Total: Total CPU hours used by jobs."),
    ).toBeTruthy();
    expect(screen.queryByText("Software availability")).toBeNull();
  });

  it("gives the panel to a newer software comparison on reload", () => {
    const comparison = [
      {
        type: "tool",
        name: "compare_software_availability",
        tool_call_id: "cmp",
        content: JSON.stringify({
          requested_software: ["gromacs"],
          requested_resources: ["delta"],
          all_resources_found: ["delta"],
          comparison: [
            {
              software: "gromacs",
              found: true,
              available_on: ["delta"],
              resource_count: 1,
            },
          ],
        }),
      },
    ] as Message[];
    useMessages([...turn(payload()), ...comparison]);
    render(tree());
    expect(screen.getByText("Software availability")).toBeTruthy();
  });
});

/** Stored tables the fake agent serves, by id, and the requests it got. */
const storedTables = new Map<string, Json>();
const fetched: string[] = [];
let failures = 0;
vi.mocked(threadGet).mockImplementation((apiUrl, threadId) => async (path) => {
  fetched.push(`${apiUrl}/threads/${threadId}/${path}`);
  const body = storedTables.get(path.replace("attachments/", ""));
  if (failures > 0 || !body) {
    failures = Math.max(0, failures - 1);
    return new Response('{"detail":"Thread not found"}', { status: 404 });
  }
  return new Response(JSON.stringify(body), { status: 200 });
});

function table(over: Json = {}): Json {
  return {
    version: 1,
    source: "XDMoD",
    realm: "Jobs",
    metric: "total_cpu_hours",
    dimension: "person",
    dataset_type: "aggregate",
    aggregation_unit: "Auto",
    requested: { start: "2025-01-01", end: "2025-12-31" },
    filters: {},
    columns: [
      { name: "User", kind: "label" },
      { name: "CPU Hours: Total", kind: "number" },
    ],
    rows: Array.from({ length: 250 }, (_, i) => [`user ${i}`, 1000 - i]),
    row_count: 250,
    retrieved: "2026-11-10T12:00:00+00:00",
    ...over,
  };
}

let tableIds = 0;
/** Stores the table with the fake agent and returns the reference the message keeps. */
function stored(p: Json): Json {
  const id = (++tableIds).toString(16).padStart(32, "0");
  storedTables.set(id, p);
  const { rows: _rows, ...ref } = p;
  return { ...ref, id, kind: "table" };
}

/** One question whose answer fetched the full table with get_raw_data. */
function tableTurn(p: Json, key = "raw-1"): Message[] {
  return [
    { id: `h-${key}`, type: "human", content: "q" },
    {
      id: `ai-pre-${key}`,
      type: "ai",
      content: "",
      tool_calls: [{ id: key, name: "get_raw_data", args: {} }],
    },
    {
      id: `tool-${key}`,
      type: "tool",
      name: "get_raw_data",
      tool_call_id: key,
      content: "summary",
      artifact: { structured_content: { table_ref: stored(p) } },
    },
    { id: `ai-${key}`, type: "ai", content: "Here it is." },
  ] as unknown as Message[];
}

const bodyRows = () =>
  within(screen.getByRole("region", { name: "Data table" }))
    .getAllByRole("row")
    .slice(1);
const tableShown = () => screen.findByRole("region", { name: "Data table" });

function captureDownloads() {
  const blobs: Blob[] = [];
  const names: string[] = [];
  URL.createObjectURL = vi.fn((b: Blob) => {
    blobs.push(b);
    return "blob:csv";
  }) as never;
  URL.revokeObjectURL = vi.fn();
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
  return { blobs, names, restore: () => click.mockRestore() };
}

describe("XdmodChartPanel data tables", () => {
  it("fetches the rows when it opens, then shows a page at a time", async () => {
    useMessages(tableTurn(table()));
    render(tree());
    expect(screen.getByText("panel open")).toBeTruthy();
    expect(
      screen.getAllByText("CPU Hours: Total by User").length,
    ).toBeGreaterThan(0);
    // The caption comes from the reference, before any rows arrive.
    expect(
      screen.getByText("250 rows, one per user. The CSV has every row."),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading the table…");

    await tableShown();
    expect(fetched.at(-1)).toBe(
      `http://agent.test/threads/thread-1/attachments/${tableIds
        .toString(16)
        .padStart(32, "0")}`,
    );
    // No chart to switch to.
    expect(screen.queryByRole("group", { name: "Show as" })).toBeNull();
    expect(bodyRows()).toHaveLength(100);
    expect(bodyRows()[0].textContent).toBe("user 01,000");
    expect(screen.getByText("Rows 1 to 100 of 250")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(bodyRows()[0].textContent).toBe("user 100900");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(bodyRows()).toHaveLength(50);
    expect(screen.getByText("Rows 201 to 250 of 250")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Next" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("downloads every row as CSV, not just the page", async () => {
    useMessages(tableTurn(table()));
    render(tree());
    await tableShown();
    const downloads = captureDownloads();
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    downloads.restore();
    expect(downloads.names).toEqual([
      "xdmod-cpu-hours-total-by-user-2025-01-01-to-2025-12-31.csv",
    ]);
    const lines = (await downloads.blobs[0].text()).split("\n");
    expect(lines[0]).toBe("User,CPU Hours: Total");
    expect(lines).toHaveLength(251);
    expect(lines.at(-1)).toBe("user 249,751");
  });

  it("says when the rows couldn't be loaded and tries again on Retry", async () => {
    failures = 1;
    useMessages(tableTurn(table()));
    render(tree());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The table failed to load.");
    expect(screen.queryByRole("region", { name: "Data table" })).toBeNull();

    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await tableShown();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(bodyRows()).toHaveLength(100);
  });

  it("fetches the rows for Download CSV after a failed load", async () => {
    failures = 1;
    useMessages(tableTurn(table()));
    render(tree());
    await screen.findByRole("alert");
    const downloads = captureDownloads();
    fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
    await tableShown();
    downloads.restore();
    expect(downloads.names).toHaveLength(1);
    expect((await downloads.blobs[0].text()).split("\n")).toHaveLength(251);
  });

  it("refuses rows that don't match the reference", async () => {
    const turn = tableTurn(table());
    const id = [...storedTables.keys()].at(-1) as string;
    storedTables.set(id, { rows: [["only one cell"]] });
    useMessages(turn);
    render(tree());
    expect((await screen.findByRole("alert")).textContent).toContain(
      "failed to load",
    );
  });

  it("shows periods at the table's unit", async () => {
    useMessages(
      tableTurn(
        table({
          dataset_type: "timeseries",
          aggregation_unit: "Month",
          dimension: "resource",
          columns: [
            { name: "Period", kind: "period" },
            { name: "Resource", kind: "label" },
            { name: "CPU Hours: Total", kind: "number" },
          ],
          rows: [
            ["2025-01-01", "Delta", 1.5],
            ["2025-01-01", "Anvil", null],
          ],
          row_count: 2,
        }),
      ),
    );
    render(tree());
    await tableShown();
    expect(bodyRows().map((r) => r.textContent)).toEqual([
      "Jan 2025Delta1.5",
      "Jan 2025Anvil—",
    ]);
    expect(screen.queryByText(/Rows 1 to/)).toBeNull();
  });

  it("lists an answer's chart and table together in its switcher", async () => {
    const messages = [
      { id: "h", type: "human", content: "q" },
      {
        id: "pre",
        type: "ai",
        content: "",
        tool_calls: [
          { id: "chart", name: "get_chart_data", args: {} },
          { id: "raw", name: "get_raw_data", args: {} },
        ],
      },
      {
        id: "t-chart",
        type: "tool",
        name: "get_chart_data",
        tool_call_id: "chart",
        content: "",
        artifact: { structured_content: { chart: payload() } },
      },
      {
        id: "t-raw",
        type: "tool",
        name: "get_raw_data",
        tool_call_id: "raw",
        content: "",
        artifact: { structured_content: { table_ref: stored(table()) } },
      },
      { id: "answer", type: "ai", content: "a" },
    ] as unknown as Message[];
    useMessages(messages);
    render(tree());
    const switcher = screen.getByRole("group", {
      name: "Charts and tables in this answer",
    });
    const buttons = within(switcher).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "CPU Hours: Total",
      "CPU Hours: Total by User · table",
    ]);
    expect(screen.getByRole("group", { name: "Show as" })).toBeTruthy();
    fireEvent.click(buttons[1]);
    expect(screen.queryByRole("group", { name: "Show as" })).toBeNull();
    await tableShown();
    expect(bodyRows()).toHaveLength(100);
  });

  it("brings an earlier answer's table back when asked", async () => {
    useMessages([...tableTurn(table(), "old"), ...turn(payload(), "c-new")]);
    render(tree());
    expect(screen.queryByRole("region", { name: "Data table" })).toBeNull();
    act(() => showChart("old"));
    await tableShown();
    expect(bodyRows()).toHaveLength(100);
  });

  it("keeps the rows of only the few tables shown most recently", async () => {
    // Each 50,000-row table is megabytes; a long session mustn't keep them all.
    const turns = Array.from({ length: 5 }, (_, i) =>
      tableTurn(table(), `lru-${i}`),
    );
    const ids = [...storedTables.keys()].slice(-5);
    useMessages(turns.flat());
    const { rerender } = render(tree());
    for (let i = 0; i < 5; i++) {
      act(() => showChart(`lru-${i}`));
      rerender(tree());
      await tableShown();
    }
    const fetchesOf = (id: string) =>
      fetched.filter((url) => url.endsWith(id)).length;
    // The newest answer's table opened first, then fell out of memory as
    // three others were shown, so it was fetched again.
    expect(ids.map(fetchesOf)).toEqual([1, 1, 1, 1, 2]);

    // The newest few come from memory; an older one is fetched again.
    act(() => showChart("lru-3"));
    rerender(tree());
    await tableShown();
    expect(fetchesOf(ids[3])).toBe(1);
    act(() => showChart("lru-0"));
    rerender(tree());
    await tableShown();
    expect(fetchesOf(ids[0])).toBe(2);
  });

  it("on reload, stays closed when the newest answer has no table", () => {
    const before = fetched.length;
    useMessages([
      ...tableTurn(table()),
      { id: "h-later", type: "human", content: "thanks" },
      { id: "ai-later", type: "ai", content: "welcome" },
    ] as Message[]);
    render(tree());
    expect(screen.getByText("panel closed")).toBeTruthy();
    // A closed panel fetches nothing.
    expect(fetched.length).toBe(before);
  });
});
