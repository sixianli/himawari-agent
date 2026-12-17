(() => {
  if (globalThis.__himawariGuard) return;
  const top = window === window.top;
  const state = { acting: false, stopped: false, host: null, line: null };
  globalThis.__himawariGuard = state;

  const stop = () => {
    if (state.acting || state.stopped) return;
    state.stopped = true;
    chrome.runtime.sendMessage({ type: "himawari-stop" }).catch(() => undefined);
  };

  const show = (text, button) => {
    if (!top || !document.documentElement) return;
    if (!state.host) {
      state.host = document.createElement("himawari-guard");
      const root = state.host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = [
        ":host{all:initial;position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647}",
        ".bar{display:flex;align-items:center;gap:12px;max-width:min(640px,calc(100vw - 32px));padding:8px 8px 8px 16px;border-radius:999px;background:#1f1e1d;color:#faf9f5;font:13px/1.4 -apple-system,BlinkMacSystemFont,'Helvetica Neue',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25)}",
        "button{all:unset;cursor:pointer;padding:6px 14px;border-radius:999px;background:#faf9f5;color:#1f1e1d;font-weight:600;white-space:nowrap}",
        "button:focus-visible{outline:2px solid #d97757;outline-offset:2px}",
      ].join("");
      const bar = document.createElement("div");
      bar.className = "bar";
      bar.setAttribute("role", "status");
      state.line = document.createElement("span");
      state.button = document.createElement("button");
      state.button.type = "button";
      state.button.addEventListener("click", stop);
      bar.append(state.line, state.button);
      root.append(style, bar);
    }
    state.line.textContent = text;
    state.button.textContent = button ?? "";
    state.button.hidden = !button;
    if (!state.host.isConnected) document.documentElement.append(state.host);
  };

  const hide = () => {
    state.host?.remove();
  };

  const onInput = (event) => {
    if (!event.isTrusted) return;
    if (event.type === "keydown" && event.key !== "Escape") return;
    stop();
  };
  window.addEventListener("pointerdown", onInput, true);
  window.addEventListener("keydown", onInput, true);

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;
    if (message.type === "himawari-acting") state.acting = message.on === true;
    if (message.type === "himawari-working") {
      state.stopped = false;
      show(chrome.i18n.getMessage("working"), chrome.i18n.getMessage("stop"));
    }
    if (message.type === "himawari-stopped") {
      state.stopped = true;
      show(chrome.i18n.getMessage("stopped"), null);
      setTimeout(hide, 5000);
    }
    if (message.type === "himawari-released") {
      state.stopped = true;
      hide();
    }
  });

  if (!state.stopped) show(chrome.i18n.getMessage("working"), chrome.i18n.getMessage("stop"));
})();
