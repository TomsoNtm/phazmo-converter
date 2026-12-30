/** Darkmatter drop-down menus in place of the native grey <select> popups. */
const dmSelectRefreshers: Array<() => void> = [];
let activeDmMenu: { el: HTMLDivElement; btn: HTMLButtonElement } | null = null;

export const isSelectOpen = () => activeDmMenu !== null;

export function closeActiveDmMenu() {
  if (!activeDmMenu) return;
  activeDmMenu.el.remove();
  activeDmMenu.btn.classList.remove("is-open");
  activeDmMenu = null;
}

export function syncCustomSelects() {
  dmSelectRefreshers.forEach((fn) => fn());
}

/** Called once, after the page is loaded. */
export function enhanceCustomSelects() {
  document.addEventListener("pointerdown", (e) => {
    const target = e.target as Node;
    if (activeDmMenu && !activeDmMenu.el.contains(target) && !activeDmMenu.btn.contains(target)) closeActiveDmMenu();
  });
  // Before the other handlers, so that Escape closes only the menu and not the window under it
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !activeDmMenu) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const { el, btn } = activeDmMenu;
    const hadFocus = el.contains(document.activeElement);
    closeActiveDmMenu();
    if (hadFocus) btn.focus();
  }, true);
  window.addEventListener("resize", closeActiveDmMenu);

  document.querySelectorAll<HTMLSelectElement>("select.studio-select, select.fade-select").forEach((sel) => {
    const isCompact = sel.classList.contains("fade-select");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `dm-select-btn${isCompact ? " is-compact" : ""}`;
    const labelSpan = document.createElement("span");
    const chev = document.createElement("span");
    chev.className = "dm-select-chev";
    chev.innerHTML = `<svg width="${isCompact ? 9 : 11}" height="${isCompact ? 9 : 11}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>`;
    btn.append(labelSpan, chev);

    sel.classList.add("dm-native-hidden");
    sel.insertAdjacentElement("afterend", btn);

    const refresh = () => {
      btn.classList.toggle("hidden", sel.classList.contains("hidden"));
      btn.disabled = sel.disabled;
      const opt = sel.options[sel.selectedIndex];
      labelSpan.textContent = opt ? opt.textContent : sel.value;
    };
    dmSelectRefreshers.push(refresh);
    refresh();

    const obs = new MutationObserver(refresh);
    obs.observe(sel, { attributes: true, attributeFilter: ["class", "disabled"] });
    sel.addEventListener("change", refresh);

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeDmMenu?.btn === btn) {
        closeActiveDmMenu();
        return;
      }
      closeActiveDmMenu();

      const menu = document.createElement("div");
      menu.className = "dm-select-menu";
      if (isCompact) menu.style.minWidth = "78px";

      Array.from(sel.options).forEach((opt) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = `dm-select-opt${opt.value === sel.value ? " is-selected" : ""}`;
        item.innerHTML = `<span></span><span class="dm-select-check">✓</span>`;
        (item.firstElementChild as HTMLElement).textContent = opt.textContent || opt.value;
        item.addEventListener("click", (ev) => {
          ev.stopPropagation();
          sel.value = opt.value;
          sel.dispatchEvent(new Event("change", { bubbles: true }));
          refresh();
          closeActiveDmMenu();
          if (ev.detail === 0) btn.focus();
        });
        menu.appendChild(item);
      });

      document.body.appendChild(menu);
      const r = btn.getBoundingClientRect();
      const mw = Math.max(r.width, isCompact ? 78 : 176);
      menu.style.minWidth = `${mw}px`;
      const mh = menu.offsetHeight || 160;
      const spaceBelow = window.innerHeight - r.bottom - 10;
      const top = spaceBelow >= mh ? r.bottom + 5 : Math.max(8, r.top - mh - 5);
      const left = Math.min(window.innerWidth - mw - 10, Math.max(8, r.right - mw));
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;

      btn.classList.add("is-open");
      activeDmMenu = { el: menu, btn };

      // Opened with the keyboard: arrows move, Enter picks, Tab goes back to the button
      const opts = Array.from(menu.querySelectorAll<HTMLButtonElement>(".dm-select-opt"));
      menu.addEventListener("keydown", (ev) => {
        const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
        if (!step && ev.key !== "Tab") return;
        ev.preventDefault();
        ev.stopPropagation();
        if (step) opts[(opts.indexOf(document.activeElement as HTMLButtonElement) + step + opts.length) % opts.length].focus();
        else { closeActiveDmMenu(); btn.focus(); }
      });
      if (e.detail === 0) (opts.find((o) => o.classList.contains("is-selected")) ?? opts[0])?.focus();
    });
  });
}
