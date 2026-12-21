export function describeVaultTarget(element) {
  const style = getComputedStyle(element);
  const box = element.getBoundingClientRect();
  const visible =
    style.display !== "none" &&
    style.visibility !== "hidden" &&
    Number(style.opacity) > 0 &&
    box.width > 0 &&
    box.height > 0;
  const form = element.form ?? null;
  let formOrigin = location.origin;
  if (form) {
    try {
      formOrigin = new URL(form.action, location.href).origin;
    } catch {
      formOrigin = "";
    }
  }
  return {
    tag: element.tagName,
    type: (element.getAttribute("type") || "").toLowerCase(),
    inDocument: element.getRootNode() === document,
    visible,
    disabled: Boolean(element.disabled || element.readOnly),
    formOrigin,
    formIndex: form ? [...document.forms].indexOf(form) : -1,
  };
}

export function snapshotScript({ attribute, prefix }) {
  const INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "tab",
    "menuitem",
    "option",
    "switch",
    "textbox",
    "combobox",
    "searchbox",
    "slider",
  ]);
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD"]);
  for (const old of document.querySelectorAll(`[${attribute}]`)) old.removeAttribute(attribute);
  const lines = [];
  let current = "";
  let counter = 0;
  const flush = () => {
    const text = current.replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
    current = "";
  };
  const hidden = (element) => {
    if (element.getAttribute("aria-hidden") === "true" || element.hidden) return true;
    const style = getComputedStyle(element);
    return style.display === "none" || style.visibility === "hidden";
  };
  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit && INTERACTIVE_ROLES.has(explicit)) return explicit;
    const tag = element.tagName;
    if (tag === "A" && element.hasAttribute("href")) return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const type = (element.getAttribute("type") || "text").toLowerCase();
      if (type === "hidden") return null;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (type === "checkbox" || type === "radio") return type;
      if (type === "search") return "searchbox";
      return "textbox";
    }
    if (element.isContentEditable && element.getAttribute("contenteditable") !== null)
      return "textbox";
    return null;
  };
  const nameOf = (element) => {
    const label =
      element.getAttribute("aria-label") ||
      element.labels?.[0]?.innerText ||
      (element.tagName === "INPUT" ? "" : element.innerText) ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      element.getAttribute("alt") ||
      (element.tagName === "INPUT" &&
      ["button", "submit", "reset"].includes((element.getAttribute("type") || "").toLowerCase())
        ? element.value
        : "") ||
      "";
    const text = label.replace(/\s+/g, " ").trim();
    return text.length > 100 ? `${text.slice(0, 100)}…` : text;
  };
  const stateOf = (element, role) => {
    const parts = [];
    if (role === "textbox" || role === "searchbox" || role === "combobox") {
      const type = (element.getAttribute("type") || "").toLowerCase();
      const value =
        element.tagName === "SELECT"
          ? element.options[element.selectedIndex]?.text || ""
          : element.isContentEditable
            ? element.innerText
            : element.value || "";
      if (type === "password") parts.push(value ? "value hidden" : "empty");
      else parts.push(value ? `value "${value.replace(/\s+/g, " ").slice(0, 100)}"` : "empty");
    }
    if (role === "checkbox" || role === "radio" || role === "switch")
      parts.push(
        element.checked || element.getAttribute("aria-checked") === "true"
          ? "checked"
          : "unchecked",
      );
    if (element.disabled || element.getAttribute("aria-disabled") === "true")
      parts.push("disabled");
    return parts.length ? ` (${parts.join(", ")})` : "";
  };
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|table-caption)$/;
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      current += ` ${node.textContent}`;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node;
    if (SKIP.has(element.tagName.toUpperCase()) || hidden(element)) return;
    const role = roleOf(element);
    if (role) {
      counter += 1;
      const ref = `${prefix}e${counter}`;
      element.setAttribute(attribute, ref);
      current += ` [${ref} ${role} "${nameOf(element)}"${stateOf(element, role)}]`;
      if (element.tagName !== "SELECT") return;
      return;
    }
    if (element.tagName === "IFRAME") {
      current += " [frame]";
      return;
    }
    const block = BLOCK.test(getComputedStyle(element).display) || element.tagName === "BR";
    if (block) flush();
    for (const child of element.childNodes) walk(child);
    if (block) flush();
  };
  if (document.body) walk(document.body);
  flush();
  return lines.join("\n");
}

export function isPlainLink(element) {
  const anchor = element.closest("a[href]");
  if (!anchor || anchor.hasAttribute("download")) return false;
  if (element.closest("button, input, select, textarea, [role=button]")) return false;
  let url;
  try {
    url = new URL(anchor.href, document.baseURI);
  } catch {
    return false;
  }
  return url.protocol === "https:" || url.protocol === "http:";
}

export function textWindow(text, offset, limit) {
  const start = Math.min(offset, text.length);
  const furthest = start + limit;
  if (furthest >= text.length) return { text: text.slice(start), truncated: false };
  const lineEnd = text.lastIndexOf("\n", furthest);
  const nextOffset = lineEnd > start ? lineEnd + 1 : furthest;
  return { text: text.slice(start, nextOffset), truncated: true, nextOffset };
}
