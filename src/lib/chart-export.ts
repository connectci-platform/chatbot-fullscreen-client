import {
  captionLines,
  chartCsv,
  chartFileName,
  type CaptionFacts,
  type ChartView,
} from "@connectci/xdmod-charts";

export function saveBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  // Let the click start the download before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadChartCsv(view: ChartView): void {
  saveBlob(
    new Blob([chartCsv(view)], { type: "text/csv;charset=utf-8" }),
    `${chartFileName(view)}.csv`,
  );
}

/** Greedy word wrap; a word wider than the line gets a line of its own. */
export function wrapText(
  text: string,
  maxWidth: number,
  measure: (s: string) => number,
): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't draw the chart image"));
    img.src = src;
  });
}

export type LegendEntry = { name: string; color: string };

const SCALE = 2;
const PAD = 16;
const FONT = "Archivo, Arial, Helvetica, sans-serif";
const TEXT = "#0b0b0b";
const MUTED = "#52514e";
const CAPTION_SIZE = 12;
const CAPTION_LINE = 17;
const LEGEND_LINE = 20;
const LEGEND_FONT = `13px ${FONT}`;
const LEGEND_INDENT = 18;
const TITLE_FONT = `600 15px ${FONT}`;
const TITLE_LINE = 21;

/**
 * Saves the chart as a PNG with its legend and caption, so the picture
 * carries its own context when it's pasted somewhere else. The chart's SVG is
 * drawn as an image, so its colors must be literal (no CSS variables).
 */
export async function downloadChartPng(
  svg: SVGSVGElement,
  caption: CaptionFacts,
  fileName: string,
  {
    legend = [],
    shown = 1,
    title,
  }: { legend?: LegendEntry[]; shown?: number; title?: string } = {},
): Promise<void> {
  const width =
    Number(svg.getAttribute("width")) || svg.getBoundingClientRect().width;
  const height =
    Number(svg.getAttribute("height")) || svg.getBoundingClientRect().height;

  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.setAttribute("font-family", FONT);
  const markup = new XMLSerializer().serializeToString(clone);
  const img = await loadImage(
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`,
  );

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Couldn't draw the chart image");

  const textWidth = width - PAD * 2;
  ctx.font = `${CAPTION_SIZE}px ${FONT}`;
  const lines = captionLines(caption, shown).flatMap((line) =>
    wrapText(line, textWidth, (s) => ctx.measureText(s).width),
  );
  ctx.font = TITLE_FONT;
  const titleLines = title
    ? wrapText(title, textWidth, (s) => ctx.measureText(s).width)
    : [];
  const titleHeight = titleLines.length
    ? titleLines.length * TITLE_LINE + PAD / 2
    : 0;
  ctx.font = LEGEND_FONT;
  const legendLines = (legend.length > 1 ? legend : []).map((entry) => ({
    color: entry.color,
    lines: wrapText(
      entry.name,
      textWidth - LEGEND_INDENT,
      (s) => ctx.measureText(s).width,
    ),
  }));
  const legendHeight =
    legendLines.reduce((n, entry) => n + entry.lines.length, 0) * LEGEND_LINE;
  const total =
    PAD +
    titleHeight +
    legendHeight +
    height +
    PAD / 2 +
    lines.length * CAPTION_LINE +
    PAD;

  canvas.width = width * SCALE;
  canvas.height = total * SCALE;
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, total);
  ctx.textBaseline = "top";

  let y = PAD;
  ctx.font = TITLE_FONT;
  ctx.fillStyle = TEXT;
  for (const line of titleLines) {
    ctx.fillText(line, PAD, y);
    y += TITLE_LINE;
  }
  if (titleLines.length) y += PAD / 2;
  ctx.font = LEGEND_FONT;
  for (const entry of legendLines) {
    ctx.fillStyle = entry.color;
    ctx.fillRect(PAD, y + 5, 12, 3);
    ctx.fillStyle = TEXT;
    for (const line of entry.lines) {
      ctx.fillText(line, PAD + LEGEND_INDENT, y);
      y += LEGEND_LINE;
    }
  }
  ctx.drawImage(img, 0, y, width, height);
  y += height + PAD / 2;

  ctx.font = `${CAPTION_SIZE}px ${FONT}`;
  ctx.fillStyle = MUTED;
  for (const line of lines) {
    ctx.fillText(line, PAD, y);
    y += CAPTION_LINE;
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("Couldn't save the chart image");
  saveBlob(blob, `${fileName}.png`);
}
