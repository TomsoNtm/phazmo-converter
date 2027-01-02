/** Phazmo Beam window: sends Library files to a phone over the local network. */
import { invoke } from "@tauri-apps/api/core";
import { $, setText } from "./dom";
import { friendlyError } from "./errors";

interface BeamAddress {
  label: string;
  url: string;
  qrSvg: string;
}

interface BeamInfo {
  addresses: BeamAddress[];
  pin: string;
  trackCount: number;
}

interface BeamStatus {
  connected: boolean;
  /** A file or the ZIP is on its way right now. */
  sending: boolean;
  sent: number;
  total: number;
  locked: boolean;
}

interface BeamHost {
  getTargets: () => { path: string }[];
  scopeLabel: (count: number) => string;
  showToast: (msg: string, opts?: { type?: "info" | "ok" | "warn" | "error"; key?: string; durationMs?: number; actionLabel?: string; onAction?: () => void }) => void;
  /** Asks before × breaks off a transfer. Without it the question is a message with a Stop button. */
  confirmDialog?: (opts: { title: string; detail: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => Promise<boolean>;
}

const STATUS_EVERY_MS = 1000;
const NO_PHONE_HINT_MS = 20_000;
const HIDDEN_TOAST_MS = 10_000;

const beamModal = $<HTMLDivElement>("beam-modal");
const beamSub = $<HTMLDivElement>("beam-sub");
const beamAddresses = $<HTMLDivElement>("beam-addresses");
const beamQrWrap = $<HTMLDivElement>("beam-qr-wrap");
const beamUrl = $<HTMLSpanElement>("beam-url");
const beamPin = $<HTMLSpanElement>("beam-pin");
const beamStatus = $<HTMLDivElement>("beam-status");
const beamStatusText = $<HTMLSpanElement>("beam-status-text");
const beamHint = $<HTMLDivElement>("beam-hint");
const btnBeamLib = $<HTMLButtonElement>("btn-beam-lib");

let statusTimer: number | null = null;
/** The server is on, with the window shown or not. */
let isRunning = false;
let lastStatus: BeamStatus | null = null;
let host: BeamHost;

export const isBeamOpen = () => !beamModal.classList.contains("hidden");
/** A phone is connected or a file is on its way. */
export const isBeamBusy = () => ["connected", "sending"].includes(beamStatus.dataset.state ?? "");
/** The server goes on behind a hidden window. */
export const isBeamRunning = () => isRunning;

function stopStatus() {
  if (statusTimer !== null) window.clearInterval(statusTimer);
  statusTimer = null;
}

export function showBeam() {
  if (isRunning) beamModal.classList.remove("hidden");
}

/** Escape and a click beside the window: only the window goes, the phone can go on. */
export async function closeBeam() {
  // Wrong PINs have ended this session, so there is nothing to go on
  if (!isRunning || lastStatus?.locked) return stopBeam();
  beamModal.classList.add("hidden");
  host.showToast("Beam goes on", { key: "beam", actionLabel: "Show", onAction: showBeam, durationMs: HIDDEN_TOAST_MS });
}

/** Closes the window and the server, which breaks off a transfer. */
export async function stopBeam() {
  isRunning = false;
  lastStatus = null;
  beamModal.classList.add("hidden");
  stopStatus();
  await invoke("stop_beam_server").catch(() => {});
}

/** The ×: asks only while a file is on its way. */
async function askToStop() {
  if (!lastStatus?.sending) return stopBeam();
  const left = lastStatus.total - lastStatus.sent;
  const detail = `${left} ${left === 1 ? "song has" : "songs have"} not reached the phone yet.`;
  if (!host.confirmDialog) {
    host.showToast(`A transfer is running: ${detail}`, { type: "warn", key: "beam", actionLabel: "Stop", onAction: stopBeam });
    return;
  }
  if (await host.confirmDialog({ title: "Stop the Transfer?", detail, confirmLabel: "Stop", cancelLabel: "Keep Sending", danger: true })) await stopBeam();
}

function showAddress(address: BeamAddress) {
  const svg = new DOMParser().parseFromString(address.qrSvg, "image/svg+xml").documentElement;
  // Text that is no SVG gives an error page instead
  beamQrWrap.replaceChildren(...(svg instanceof SVGSVGElement ? [document.importNode(svg, true)] : []));
  beamUrl.textContent = address.url.split("?")[0];
}

/** Two buttons, shown only when the PC is in two networks and the right one cannot be known. */
function renderAddresses(addresses: BeamAddress[]) {
  beamAddresses.innerHTML = "";
  beamAddresses.classList.toggle("hidden", addresses.length < 2);
  addresses.forEach((address, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `fmt-btn${i === 0 ? " active" : ""}`;
    const name = document.createElement("span");
    name.className = "fmt-name";
    name.textContent = `${address.label} · ${new URL(address.url).hostname}`;
    btn.appendChild(name);
    btn.addEventListener("click", () => {
      beamAddresses.querySelectorAll(".fmt-btn").forEach((el) => el.classList.toggle("active", el === btn));
      showAddress(address);
    });
    beamAddresses.appendChild(btn);
  });
  showAddress(addresses[0]);
}

function renderStatus(status: BeamStatus, openedAt: number) {
  lastStatus = status;
  const { sent, total } = status;
  const [state, text] = status.locked
    ? ["locked", "Too many wrong PINs. Open Phazmo Beam again"]
    : status.sending
      ? ["sending", `Sending… ${sent}/${total} sent`]
      : sent > 0
        ? [sent >= total ? "done" : "connected", `Sent ${sent}/${total}`]
        : status.connected
          ? ["connected", "Connected"]
          : ["waiting", "Waiting for phone"];
  beamStatus.dataset.state = state;
  setText(beamStatusText, text);
  const waitingLong = !status.connected && Date.now() - openedAt > NO_PHONE_HINT_MS;
  beamHint.classList.toggle("hidden", !waitingLong);
}

function watchStatus(total: number) {
  stopStatus();
  const openedAt = Date.now();
  renderStatus({ connected: false, sending: false, sent: 0, total, locked: false }, openedAt);
  const timer = window.setInterval(async () => {
    const status = await invoke<BeamStatus | null>("get_beam_status").catch(() => null);
    // The window may have been closed or opened again in the meantime
    if (statusTimer !== timer || !status) return;
    renderStatus(status, openedAt);
    if (status.locked) stopStatus();
  }, STATUS_EVERY_MS);
  statusTimer = timer;
}

export function bindBeam(beamHost: BeamHost) {
  host = beamHost;
  const { getTargets, scopeLabel, showToast } = beamHost;
  $<HTMLButtonElement>("btn-beam-close").addEventListener("click", askToStop);
  beamModal.addEventListener("click", (e) => {
    if (e.target === beamModal) closeBeam();
  });
  let isStarting = false;
  /** The files of the running server. */
  let sentPaths = "";
  btnBeamLib.addEventListener("click", async () => {
    if (isStarting) return;
    const targets = getTargets();
    const paths = targets.map((t) => t.path);
    const isSending = lastStatus?.sending === true;
    // Starting again would break off the transfer, and for the same files there is no need
    if (isRunning && !lastStatus?.locked && (isSending || paths.join("\n") === sentPaths)) {
      showBeam();
      return;
    }
    if (!targets.length) {
      showToast("No visible audio files to send");
      return;
    }
    const scope = scopeLabel(targets.length);
    isStarting = true;
    btnBeamLib.disabled = true;
    try {
      const info = await invoke<BeamInfo>("start_beam_server", { paths });
      isRunning = true;
      sentPaths = paths.join("\n");
      const missing = targets.length - info.trackCount;
      beamSub.textContent = `${scope} over the local Wi-Fi${missing > 0 ? ` · ${missing} not found on disk` : ""}`;
      renderAddresses(info.addresses);
      beamPin.textContent = info.pin;
      watchStatus(info.trackCount);
      beamModal.classList.remove("hidden");
    } catch (err) {
      showToast(friendlyError(err).text, { type: "error", durationMs: 6000 });
    } finally {
      isStarting = false;
      btnBeamLib.disabled = false;
    }
  });
}
