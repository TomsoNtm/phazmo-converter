import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { formatBytes } from "./text";
import type { UsagePart } from "./types";

/** CPU and memory of Phazmo and its tools, at the bottom of the queue panel. Measured only while the panel is open. */
const usageEl = $<HTMLDivElement>("queue-usage");
const INTERVAL_MS = 2000;
let timer: number | null = null;
let run = 0;

const percent = (cpu: number | null) => (cpu === null ? "–" : `${cpu < 10 ? cpu.toFixed(1) : Math.round(cpu)}%`);

function render(parts: UsagePart[]) {
  usageEl.classList.toggle("hidden", !parts.length);
  const cpu = parts.some((p) => p.cpu === null) ? null : parts.reduce((sum, p) => sum + (p.cpu ?? 0), 0);
  const rows: [string, string, string][] = [
    ["Resource use", percent(cpu), formatBytes(parts.reduce((sum, p) => sum + p.memory, 0))],
    ...parts.map((p): [string, string, string] => [
      p.name === "ffmpeg" && p.count > 1 ? `${p.name} ×${p.count}` : p.name, percent(p.cpu), formatBytes(p.memory),
    ]),
  ];
  usageEl.replaceChildren(...rows.flat().map((text) => {
    const cell = document.createElement("span");
    cell.textContent = text;
    return cell;
  }));
}

export function startUsage() {
  stopUsage();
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
  run++;
  if (timer !== null) window.clearTimeout(timer);
  timer = null;
}
