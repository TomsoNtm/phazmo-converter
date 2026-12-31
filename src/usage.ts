import { invoke } from "@tauri-apps/api/core";
import { $, setText } from "./dom";
import { formatBytes } from "./text";
import type { UsagePart } from "./types";

/** CPU and memory of Phazmo and its tools, in Settings under Advanced. Measured only while they can be seen there. */
const totalEl = $<HTMLSpanElement>("usage-total");
const partsEl = $<HTMLDivElement>("usage-parts");
const INTERVAL_MS = 2000;
let timer: number | null = null;
let run = 0;
let isRunning = false;

const percent = (cpu: number | null) => (cpu === null ? "–" : `${cpu < 10 ? cpu.toFixed(1) : Math.round(cpu)}%`);

function render(parts: UsagePart[]) {
  if (parts.length === 0) return setText(totalEl, "Not available");
  const cpu = parts.some((p) => p.cpu === null) ? null : parts.reduce((sum, p) => sum + (p.cpu ?? 0), 0);
  setText(totalEl, `${percent(cpu)} · ${formatBytes(parts.reduce((sum, p) => sum + p.memory, 0))}`);
  const cells = parts.flatMap((p) => [
    p.name === "ffmpeg" && p.count > 1 ? `${p.name} ×${p.count}` : p.name, percent(p.cpu), formatBytes(p.memory),
  ]);
  partsEl.replaceChildren(...cells.map((text) => {
    const cell = document.createElement("span");
    cell.textContent = text;
    return cell;
  }));
}

export function startUsage() {
  if (isRunning) return;
  isRunning = true;
  const mine = run;
  const tick = async () => {
    const parts = await invoke<UsagePart[]>("resource_usage").catch(() => []);
    if (mine !== run) return;
    render(parts);
    // The first percentages need a second measurement, so it comes sooner
    timer = window.setTimeout(tick, parts.some((p) => p.cpu === null) ? 700 : INTERVAL_MS);
  };
  void tick();
}

export function stopUsage() {
  isRunning = false;
  run++;
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
}
