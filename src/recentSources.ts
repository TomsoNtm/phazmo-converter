/** The last opened links, shown on the empty deck and in the command palette. */
import { $ } from "./dom";

export interface RecentSource { url: string; title: string; sub: string }

const KEY = "phazmo_recent_sources";
const MAX = 4;

const box = $<HTMLDivElement>("recent-sources");
const list = $<HTMLDivElement>("recent-list");
let openSource: (url: string) => void;

export function recentSources(): RecentSource[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((s) => typeof s?.url === "string" && typeof s.title === "string").slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function rememberSource(source: RecentSource) {
  const sources = [source, ...recentSources().filter((s) => s.url !== source.url)].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(sources));
  render();
}

function render() {
  const sources = recentSources();
  box.classList.toggle("hidden", sources.length === 0);
  list.replaceChildren(...sources.map((source) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "recent-item";
    btn.title = source.url;
    const title = document.createElement("span");
    title.className = "recent-title";
    title.textContent = source.title;
    const sub = document.createElement("span");
    sub.className = "recent-sub";
    sub.textContent = source.sub;
    btn.append(title, sub);
    btn.addEventListener("click", () => openSource(source.url));
    return btn;
  }));
}

export function bindRecentSources(open: (url: string) => void) {
  openSource = open;
  $<HTMLButtonElement>("btn-recent-clear").addEventListener("click", () => {
    localStorage.removeItem(KEY);
    render();
  });
  render();
}
