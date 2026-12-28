import { invoke } from "@tauri-apps/api/core";
import { $ } from "./dom";
import { friendlyError } from "./errors";

/** Problem report: the user reads the text first and copies it on their own. */
export function bindReport(showToast: (msg: string, opts?: { type?: "ok" | "error" }) => void) {
  const modal = $<HTMLDivElement>("report-modal");
  const text = $<HTMLPreElement>("report-text");
  const btnOpen = $<HTMLButtonElement>("btn-copy-report");
  const btnCopy = $<HTMLButtonElement>("btn-report-copy");
  const close = () => modal.classList.add("hidden");

  btnOpen.addEventListener("click", async () => {
    btnOpen.disabled = true;
    try {
      text.textContent = await invoke<string>("get_problem_report");
      text.scrollTop = 0;
      modal.classList.remove("hidden");
      btnCopy.focus();
    } catch (err) {
      showToast(`The report could not be made: ${friendlyError(err).text}`, { type: "error" });
    } finally {
      btnOpen.disabled = false;
    }
  });
  btnCopy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text.textContent ?? "");
      close();
      showToast("Report copied", { type: "ok" });
    } catch {
      // The text can still be copied by hand
      getSelection()?.selectAllChildren(text);
      showToast("Press Ctrl+C to copy the report", { type: "error" });
    }
  });
  $<HTMLButtonElement>("btn-report-close").addEventListener("click", close);
  $<HTMLButtonElement>("btn-report-cancel").addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
}
