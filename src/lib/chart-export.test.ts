import type { CaptionFacts } from "@connectci/xdmod-charts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadChartPng, wrapText } from "./chart-export";

const CAPTION: CaptionFacts = {
  measure: "CPU Hours: Total",
  definition: "Total CPU hours used by jobs.",
  counted: { start: "2026-08-01", end: "2026-10-31" },
  unit: "Month",
  filters: [],
  hasMore: false,
  incomplete: false,
  warnings: [],
  source: "XDMoD",
  retrieved: "2026-11-09",
};

describe("wrapText", () => {
  // One unit per character keeps the arithmetic obvious.
  const measure = (s: string) => s.length;

  it("breaks between words to fit the width", () => {
    expect(wrapText("one two three four", 9, measure)).toEqual([
      "one two",
      "three",
      "four",
    ]);
  });

  it("keeps a word longer than the width on its own line", () => {
    expect(wrapText("a supercalifragilistic b", 5, measure)).toEqual([
      "a",
      "supercalifragilistic",
      "b",
    ]);
  });
});

describe("downloadChartPng", () => {
  afterEach(() => vi.restoreAllMocks());

  it("draws the chart and its caption and saves a PNG", async () => {
    const drawn: string[] = [];
    const ctx = {
      scale: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillText: (text: string) => drawn.push(text),
      measureText: (text: string) => ({ width: text.length * 6 }),
      font: "",
      fillStyle: "",
      textBaseline: "",
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as never,
    );
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) =>
      cb(new Blob(["png"], { type: "image/png" })),
    );
    // jsdom never loads images, so load each one as soon as it's given a src.
    vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(
      function (this: HTMLImageElement) {
        queueMicrotask(() => this.onload?.(new Event("load")));
      },
    );
    URL.createObjectURL = vi.fn(() => "blob:png");
    URL.revokeObjectURL = vi.fn();
    const clicks: { download: string; href: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicks.push({ download: this.download, href: this.href });
    });

    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "400");
    svg.setAttribute("height", "280");

    await downloadChartPng(svg, CAPTION, "my-chart", {
      legend: [
        { name: "Delta", color: "#2a78d6" },
        { name: "Anvil", color: "#eb6834" },
        // 6px a character: the legend text fits 400 - 2*16 - 18 = 350px.
        {
          name: "Expanse GPU at " + "x".repeat(50) + " SDSC",
          color: "#1baf7a",
        },
      ],
      shown: 2,
      title: "CPU Hours: Total · Delta",
    });

    expect(ctx.drawImage).toHaveBeenCalledOnce();
    // The title comes first, so a pasted image says what it is.
    expect(drawn[0]).toBe("CPU Hours: Total · Delta");
    expect(drawn).toContain("Delta");
    // A long series name wraps instead of running off the image.
    expect(drawn).toContain("Expanse GPU at");
    expect(drawn).toContain(`${"x".repeat(50)} SDSC`);
    expect(drawn).toContain("Source: XDMoD, retrieved Nov 9, 2026");
    expect(drawn.join(" ")).toContain("Aug 1, 2026 to Oct 31, 2026, by month");
    expect(clicks).toEqual([{ download: "my-chart.png", href: "blob:png" }]);
  });
});
