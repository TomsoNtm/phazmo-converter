/** "What's New" window, the update pill and the check for a new version. */
import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import type { UpdateCheckResult } from "./types";

type ShowToast = (msg: string) => void;
let showToast: ShowToast;

const btnUpdatePill = $<HTMLButtonElement>("btn-update-pill");
const updatePillText = $<HTMLSpanElement>("update-pill-text");
const updateModal = $<HTMLDivElement>("update-modal");
const updateModalTitle = $<HTMLDivElement>("update-modal-title");
const updateModalSub = $<HTMLDivElement>("update-modal-sub");
const updateChangelogBody = $<HTMLDivElement>("update-changelog-body");
const btnUpdateClose = $<HTMLButtonElement>("btn-update-close");
const btnUpdateLater = $<HTMLButtonElement>("btn-update-later");
const btnUpdateDownload = $<HTMLButtonElement>("btn-update-download");
const btnCheckUpdate = $<HTMLButtonElement>("btn-check-update");
const depUpdateState = $<HTMLSpanElement>("dep-update-state");
const depAppVer = $<HTMLSpanElement>("dep-app-ver");
let latestUpdateUrl: string | null = null;
let latestUpdateInfo: UpdateCheckResult | null = null;
/** An installer must never be run for the portable Phazmo.exe, so a later one-click update asks this first. */
let isPortable = false;

/** False also while the backend has no such command. */
async function detectPortableBuild() {
  try {
    isPortable = (await invoke<boolean>("is_portable_build")) === true;
  } catch {
    isPortable = false;
  }
}

export const isUpdateWindowOpen = () => !updateModal.classList.contains("hidden");
export const closeUpdateWindow = () => updateModal.classList.add("hidden");

/** **bold** and `code`; the text never becomes HTML. */
function renderInlineMarkdown(parent: HTMLElement, text: string) {
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      const strong = document.createElement("strong");
      strong.textContent = tok.slice(2, -2);
      parent.appendChild(strong);
    } else if (tok.startsWith("`") && tok.endsWith("`")) {
      const code = document.createElement("code");
      code.className = "update-cl-code";
      code.textContent = tok.slice(1, -1);
      parent.appendChild(code);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function openUpdateModal(info: UpdateCheckResult) {
  updateModalTitle.textContent = `Phazmo v${info.latestVersion} Available`;
  updateModalSub.textContent = `Current: v${info.currentVersion} → New: v${info.latestVersion}${isPortable ? " · Portable" : ""}`;
  updateChangelogBody.innerHTML = "";
  const raw = (info.releaseNotes || "").trim();
  if (!raw) {
    const p = document.createElement("div");
    p.textContent = "A new version of Phazmo is ready to download from GitHub Releases.";
    updateChangelogBody.appendChild(p);
  } else {
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line === "---") continue;
      if (/^#{1,4}\s+/.test(line)) {
        const h = document.createElement("div");
        h.className = "update-cl-h";
        h.textContent = line.replace(/^#{1,4}\s+/, "");
        updateChangelogBody.appendChild(h);
      } else if (/^[-*•]\s+/.test(line)) {
        const li = document.createElement("div");
        li.className = "update-cl-li";
        renderInlineMarkdown(li, line.replace(/^[-*•]\s+/, ""));
        updateChangelogBody.appendChild(li);
      } else {
        const p = document.createElement("div");
        renderInlineMarkdown(p, line);
        updateChangelogBody.appendChild(p);
      }
    }
  }
  updateModal.classList.remove("hidden");
}

async function runAppUpdateCheck(manual = false) {
  if (manual) {
    btnCheckUpdate.disabled = true;
    btnCheckUpdate.textContent = "Checking…";
    depUpdateState.textContent = "";
  }
  try {
    const res = await invoke<UpdateCheckResult>("check_app_update");
    depAppVer.textContent = `v${res.currentVersion}`;
    if (res.updateAvailable) {
      latestUpdateUrl = res.releaseUrl;
      latestUpdateInfo = res;
      updatePillText.textContent = `Update v${res.latestVersion}`;
      btnUpdatePill.classList.remove("hidden");
      depUpdateState.textContent = `v${res.latestVersion} available`;
      btnCheckUpdate.textContent = `What's New (v${res.latestVersion})`;
      if (manual) openUpdateModal(res);
    } else {
      latestUpdateUrl = null;
      latestUpdateInfo = null;
      btnUpdatePill.classList.add("hidden");
      depUpdateState.textContent = "Up to date";
      btnCheckUpdate.textContent = "Check Updates";
      if (manual) showToast(`Phazmo v${res.currentVersion} is up to date`);
    }
  } catch (err) {
    if (manual) {
      depUpdateState.textContent = "";
      btnCheckUpdate.textContent = "Check Updates";
      showToast(`Update check failed: ${err}`);
    }
  } finally {
    btnCheckUpdate.disabled = false;
  }
}

export function bindUpdateWindow(toast: ShowToast) {
  showToast = toast;
  detectPortableBuild();
  btnUpdateClose.addEventListener("click", () => updateModal.classList.add("hidden"));
  btnUpdateLater.addEventListener("click", () => updateModal.classList.add("hidden"));
  updateModal.addEventListener("click", (e) => {
    if (e.target === updateModal) updateModal.classList.add("hidden");
  });
  btnUpdateDownload.addEventListener("click", () => {
    const url = latestUpdateInfo?.releaseUrl || latestUpdateUrl;
    if (url) invoke("open_external_url", { url }).catch(() => {});
    updateModal.classList.add("hidden");
  });
  btnUpdatePill.addEventListener("click", () => {
    if (latestUpdateInfo) openUpdateModal(latestUpdateInfo);
    else if (latestUpdateUrl) invoke("open_external_url", { url: latestUpdateUrl }).catch(() => {});
  });
  btnCheckUpdate.addEventListener("click", () => {
    if (latestUpdateInfo) {
      openUpdateModal(latestUpdateInfo);
    } else {
      runAppUpdateCheck(true);
    }
  });
  window.setTimeout(() => runAppUpdateCheck(false), 1800);
}
