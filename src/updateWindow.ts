/** "What's New" window, the update pill and the check for a new version. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { $ } from "./dom";
import { friendlyError } from "./errors";
import { updateStatusText } from "./text";
import type { UpdateCheckResult, UpdateProgress } from "./types";

type ShowToast = (msg: string, opts?: { type?: "error" }) => void;
let showToast: ShowToast;

const btnUpdatePill = $<HTMLButtonElement>("btn-update-pill");
const updatePillText = $<HTMLSpanElement>("update-pill-text");
const updateModal = $<HTMLDivElement>("update-modal");
const updateModalTitle = $<HTMLDivElement>("update-modal-title");
const updateModalSub = $<HTMLDivElement>("update-modal-sub");
const updateChangelogBody = $<HTMLDivElement>("update-changelog-body");
const btnUpdateClose = $<HTMLButtonElement>("btn-update-close");
const btnUpdateLater = $<HTMLButtonElement>("btn-update-later");
const btnUpdateCancel = $<HTMLButtonElement>("btn-update-cancel");
const btnUpdateGithub = $<HTMLButtonElement>("btn-update-github");
const btnUpdateNow = $<HTMLButtonElement>("btn-update-now");
const updateProgress = $<HTMLDivElement>("update-progress");
const updateProgressText = $<HTMLDivElement>("update-progress-text");
const updateProgressTrack = $<HTMLDivElement>("update-progress-track");
const updateProgressFill = $<HTMLDivElement>("update-progress-fill");
const btnCheckUpdate = $<HTMLButtonElement>("btn-check-update");
const depUpdateState = $<HTMLSpanElement>("dep-update-state");
const depAppVer = $<HTMLSpanElement>("dep-app-ver");
let latestUpdateUrl: string | null = null;
let latestUpdateInfo: UpdateCheckResult | null = null;
let isPortable = false;
/** The download goes on when the window is closed. */
let isUpdating = false;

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
    p.textContent = "A new version of Phazmo is ready to install.";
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

function showUpdateState(state: "idle" | "busy" | "error", text = "") {
  const isBusy = state === "busy";
  updateProgress.classList.toggle("hidden", state === "idle");
  updateProgress.classList.toggle("is-error", state === "error");
  updateProgressTrack.classList.toggle("hidden", !isBusy);
  updateProgressText.textContent = text;
  btnUpdateNow.classList.toggle("hidden", isBusy);
  btnUpdateNow.textContent = state === "error" ? "Retry" : "Update now";
  btnUpdateLater.classList.toggle("hidden", isBusy);
  btnUpdateGithub.classList.toggle("hidden", isBusy);
  btnUpdateCancel.classList.toggle("hidden", !isBusy);
  btnUpdateCancel.disabled = false;
}

function showProgress(p: UpdateProgress) {
  if (!isUpdating) return;
  const percent = p.stage !== "downloading" ? 100 : p.total > 0 ? Math.min(100, (p.downloaded / p.total) * 100) : 0;
  updateProgressText.textContent = updateStatusText(p);
  updateProgressFill.style.width = `${percent}%`;
  updatePillText.textContent = p.stage === "downloading" ? `Updating ${Math.floor(percent)}%` : "Updating…";
  btnUpdateCancel.classList.toggle("hidden", p.stage !== "downloading");
}

async function installUpdate() {
  if (!latestUpdateInfo || isUpdating) return;
  const version = latestUpdateInfo.latestVersion;
  isUpdating = true;
  updateProgressFill.style.width = "0%";
  showUpdateState("busy", "Connecting to GitHub…");
  try {
    // After `true` the app closes by itself, so the window stays as it is
    if (await invoke<boolean>("install_app_update", { version })) return;
    showUpdateState("idle");
  } catch (err) {
    const { text } = friendlyError(err);
    showUpdateState("error", text);
    if (!isUpdateWindowOpen()) showToast(`Update failed: ${text}`, { type: "error" });
  }
  isUpdating = false;
  updatePillText.textContent = `Update v${version}`;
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
      showToast(`Update check failed: ${friendlyError(err).text}`, { type: "error" });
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
  btnUpdateNow.addEventListener("click", installUpdate);
  btnUpdateCancel.addEventListener("click", () => {
    btnUpdateCancel.disabled = true;
    invoke("cancel_app_update").catch(() => {});
  });
  btnUpdateGithub.addEventListener("click", () => {
    const url = latestUpdateInfo?.releaseUrl || latestUpdateUrl;
    if (url) invoke("open_external_url", { url }).catch(() => {});
  });
  listen<UpdateProgress>("update-progress", (ev) => showProgress(ev.payload));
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
