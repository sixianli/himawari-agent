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
    maximumLength: element.maxLength > 0 ? element.maxLength : null,
  };
}

export function takesOneCharacter(element) {
  return element.maxLength === 1;
}

export function hideValue(element, hidden) {
  element.setAttribute(hidden, "");
  if (element.maxLength !== 1) return;
  const around = element.form ?? document;
  for (const box of around.querySelectorAll('input[maxlength="1"]')) box.setAttribute(hidden, "");
}

export function hiddenOnPage(hidden) {
  const boxes = [...document.querySelectorAll(`[${hidden}]`)];
  return {
    filled: boxes.some((box) => box.type !== "password" && Boolean(box.value)),
    text: `${location.href}\n${document.title}\n${document.body?.innerText ?? ""}`,
  };
}

export function hrefOf(element) {
  const link = element.closest("a[href]");
  const url = link ? new URL(link.href, location.href) : null;
  return url && (url.protocol === "https:" || url.protocol === "http:") ? url.href : null;
}

export function snapshotScript({ attribute, hidden, prefix }) {
  const ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "switch",
    "textbox",
    "combobox",
    "searchbox",
    "slider",
    "spinbutton",
    "treeitem",
  ]);
  const FIELDS = new Set(["textbox", "searchbox", "combobox"]);
  const TICKS = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "HEAD"]);
  const HOLDERS = new Set(["BODY", "UL", "OL", "TABLE", "THEAD", "TBODY", "TFOOT"]);
  const BLOCK = /^(block|flex|grid|list-item|table|table-row|table-caption)$/;
  const FORMATS = {
    date: "YYYY-MM-DD",
    time: "HH:MM",
    "datetime-local": "YYYY-MM-DDTHH:MM",
    month: "YYYY-MM",
    week: "YYYY-Www",
    color: "#rrggbb",
  };
  const TAKES_NO_ROOM = /[\u00ad\u200b\u2060]/g;
  const NAME_CHARACTERS = 300;
  const TITLE_CHARACTERS = 60;
  const OPTIONS_SHOWN = 60;
  const lines = [];
  let current = "";
  let counter = 0;
  let top = null;
  let under = false;

  const everything = (root) =>
    [...root.querySelectorAll("*")].flatMap((element) =>
      element.shadowRoot ? [element, ...everything(element.shadowRoot)] : [element],
    );
  const lastNumber = `${attribute}-last`;
  const ownRef = new RegExp(`^${prefix}e([1-9][0-9]*)$`);
  const kept = new Set();
  counter = Number(document.documentElement.getAttribute(lastNumber)) || 0;
  for (const numbered of everything(document)) {
    const ref = numbered.getAttribute(attribute);
    if (ref === null) continue;
    const own = ownRef.exec(ref);
    if (!own || kept.has(ref)) {
      numbered.removeAttribute(attribute);
      continue;
    }
    kept.add(ref);
    counter = Math.max(counter, Number(own[1]));
  }

  const flush = () => {
    const text = current.replace(TAKES_NO_ROOM, "").replace(/\s+/g, " ").trim();
    if (text) lines.push(text);
    current = "";
  };
  const tidy = (words) =>
    (words ?? "")
      .replace(TAKES_NO_ROOM, "")
      .replace(/\s+/g, " ")
      .trim()
      .replaceAll('"', "'")
      .replaceAll("[", "(")
      .replaceAll("]", ")");
  const cut = (words, limit) => (words.length > limit ? `${words.slice(0, limit)}…` : words);
  const typeOf = (element) => (element.getAttribute("type") || "").toLowerCase();
  const sized = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 1 && box.height > 1;
  };
  const drawnByItsLabel = (element, style) =>
    element.tagName === "INPUT" &&
    ["checkbox", "radio", "file"].includes(typeOf(element)) &&
    (style.display === "none" ||
      style.visibility !== "visible" ||
      Number(style.opacity) === 0 ||
      !sized(element)) &&
    [...(element.labels ?? [])].some(sized);

  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit && ROLES.has(explicit)) return explicit;
    const tag = element.tagName;
    if (tag === "A" && element.hasAttribute("href")) return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "SELECT") return "combobox";
    if (tag === "TEXTAREA") return "textbox";
    if (tag === "INPUT") {
      const type = typeOf(element) || "text";
      if (type === "hidden") return null;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (["checkbox", "radio", "file"].includes(type)) return type;
      if (type === "search") return "searchbox";
      return "textbox";
    }
    if (element.isContentEditable && element.getAttribute("contenteditable") !== null)
      return "textbox";
    return null;
  };

  const childrenOf = (element) => {
    if (element.shadowRoot) return element.shadowRoot.childNodes;
    if (element.tagName === "SLOT") {
      const given = element.assignedNodes();
      return given.length > 0 ? given : element.childNodes;
    }
    if (element.tagName === "DETAILS" && !element.open)
      return [...element.children].filter((child) => child.tagName === "SUMMARY").slice(0, 1);
    return element.childNodes;
  };
  const wordsIn = (node, leaveOut) => {
    if (node.nodeType === Node.TEXT_NODE) return ` ${node.textContent}`;
    if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has(node.tagName.toUpperCase())) return "";
    if (node.tagName === "IMG") return ` ${node.getAttribute("alt") || ""}`;
    return [...childrenOf(node)]
      .filter((child) => child.nodeType !== Node.ELEMENT_NODE || !leaveOut(child))
      .map((child) => wordsIn(child, leaveOut))
      .join("");
  };
  const isField = (element) => FIELDS.has(roleOf(element));
  const pictureWords = (element) => {
    const picture = element.querySelector("[alt]:not([alt='']), [aria-label], [title], svg title");
    if (!picture) return "";
    return (
      picture.getAttribute("alt") ||
      picture.getAttribute("aria-label") ||
      picture.getAttribute("title") ||
      picture.textContent
    );
  };
  const nameOf = (element, role) => {
    const root = element.getRootNode();
    const labelledBy = (element.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => root.getElementById?.(id)?.innerText ?? "")
      .join(" ");
    const noWordsOfItsOwn = FIELDS.has(role) || element.tagName === "INPUT";
    const candidates = [
      () => labelledBy,
      () => element.getAttribute("aria-label"),
      () => (element.labels?.[0] ? wordsIn(element.labels[0], isField) : ""),
      () => (noWordsOfItsOwn ? "" : element.innerText),
      () => element.getAttribute("placeholder"),
      () => element.getAttribute("title"),
      () => element.getAttribute("alt"),
      () => (role === "button" && element.tagName === "INPUT" ? element.value : ""),
      () => (noWordsOfItsOwn ? element.getAttribute("name") : pictureWords(element)),
      () => (noWordsOfItsOwn ? "" : wordsIn(element, () => false)),
    ];
    for (const candidate of candidates) {
      const words = tidy(candidate());
      if (words) return words;
    }
    return "";
  };
  const whereTo = (element) => {
    if (element.tagName !== "A") return "";
    let url;
    try {
      url = new URL(element.href, document.baseURI);
    } catch {
      return "";
    }
    if (!/^https?:$/.test(url.protocol)) return "";
    return `${url.host === location.host ? "" : url.host}${url.pathname}`;
  };
  const optionsOf = (select) => {
    const options = [...select.options].map((option) => `"${tidy(option.text)}"`);
    if (options.length <= OPTIONS_SHOWN) return `options ${options.join(", ")}`;
    const start = Math.min(
      Math.max(0, select.selectedIndex - OPTIONS_SHOWN / 2),
      options.length - OPTIONS_SHOWN,
    );
    const shown = options.slice(start, start + OPTIONS_SHOWN);
    return `options ${start + 1} to ${start + shown.length} of ${options.length}: ${shown.join(", ")}`;
  };
  const rangeOf = (element) => {
    const { min, max } = element;
    if (min && max) return `number ${min} to ${max}`;
    if (min) return `number from ${min}`;
    return max ? `number up to ${max}` : "number";
  };
  const stateOf = (element, role, name) => {
    const parts = [];
    const type = typeOf(element);
    if (!name) {
      const address = whereTo(element);
      const kind = tidy(element.getAttribute("class"));
      if (address) parts.push(`to ${cut(address, TITLE_CHARACTERS)}`);
      else if (kind && !FIELDS.has(role)) parts.push(`class "${cut(kind, TITLE_CHARACTERS)}"`);
    }
    if (FIELDS.has(role)) {
      const value =
        element.tagName === "SELECT"
          ? [...element.selectedOptions].map((option) => option.text).join(", ")
          : element.isContentEditable
            ? element.innerText
            : (element.value ?? element.innerText);
      if (type === "password" || element.hasAttribute(hidden))
        parts.push(value ? "value hidden" : "empty");
      else parts.push(value ? `value "${cut(tidy(value), 100)}"` : "empty");
      if (element.tagName === "SELECT") parts.push(optionsOf(element));
      if (element.tagName === "INPUT" && FORMATS[type]) parts.push(`write as ${FORMATS[type]}`);
      if (element.tagName === "INPUT" && (type === "number" || type === "range"))
        parts.push(rangeOf(element));
      if (element.readOnly) parts.push("read-only");
    }
    if (role === "file") {
      const chosen = [...element.files].map((file) => `"${tidy(file.name)}"`).join(", ");
      parts.push(chosen ? `chosen ${chosen}` : "no file chosen");
    }
    if (TICKS.has(role))
      parts.push(
        element.checked || element.getAttribute("aria-checked") === "true"
          ? "checked"
          : "unchecked",
      );
    if (element.getAttribute("aria-selected") === "true") parts.push("selected");
    if (element.getAttribute("aria-pressed") === "true") parts.push("pressed");
    const expanded = element.getAttribute("aria-expanded");
    if (expanded === "true") parts.push("expanded");
    if (expanded === "false") parts.push("collapsed");
    if (element.disabled || element.getAttribute("aria-disabled") === "true")
      parts.push("disabled");
    return parts.length ? ` (${parts.join(", ")})` : "";
  };
  const number = (element, role, name) => {
    if (!element.hasAttribute(attribute)) {
      counter += 1;
      element.setAttribute(attribute, `${prefix}e${counter}`);
    }
    const ref = element.getAttribute(attribute);
    current += ` [${ref} ${role} "${name}"${stateOf(element, role, name)}]`;
  };

  const onlyDecoration = (element) => {
    if (element.getAttribute("aria-hidden") !== "true") return false;
    const box = element.getBoundingClientRect();
    return (
      box.right <= 0 ||
      box.left >= innerWidth ||
      Number(getComputedStyle(element).opacity) === 0 ||
      !everything(element).some((child) => roleOf(child) && sized(child))
    );
  };
  const walk = (node, around) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (around.shown && !around.controlsOnly) current += ` ${node.textContent}`;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node;
    if (under && element === top) return;
    const tag = element.tagName.toUpperCase();
    if (SKIP.has(tag) || onlyDecoration(element)) return;
    const style = getComputedStyle(element);
    const byLabel = drawnByItsLabel(element, style);
    if (style.display === "none" && !byLabel) return;
    const shown = style.visibility === "visible";
    const role = shown || byLabel ? roleOf(element) : null;
    if (role) {
      number(element, role, cut(nameOf(element, role), NAME_CHARACTERS));
      if (!["SELECT", "INPUT", "TEXTAREA"].includes(tag) && !element.isContentEditable)
        for (const child of childrenOf(element))
          walk(child, { shown, pointer: true, controlsOnly: true });
      return;
    }
    if (tag === "IFRAME") {
      if (!around.controlsOnly) current += " [frame]";
      return;
    }
    const pointer = style.cursor === "pointer";
    const holder = HOLDERS.has(tag);
    const pressed =
      shown &&
      !holder &&
      !around.controlsOnly &&
      !(tag === "LABEL" && element.control) &&
      (element.hasAttribute("onclick") || (pointer && !around.pointer)) &&
      sized(element);
    const block = !around.controlsOnly && (BLOCK.test(style.display) || tag === "BR");
    const inside = { ...around, shown, pointer: pointer && !holder };
    if (block) flush();
    if (pressed) {
      const controls = everything(element).some((child) => roleOf(child) && sized(child));
      const beside = tidy(wordsIn(element, roleOf));
      const name = controls ? beside : nameOf(element, "clickable");
      const whole = !controls && name.length <= NAME_CHARACTERS;
      if (!controls || beside)
        number(element, "clickable", whole ? name : cut(name, TITLE_CHARACTERS));
      if (whole) {
        if (block) flush();
        return;
      }
    }
    if (tag === "IMG" && shown && !around.controlsOnly && sized(element)) {
      const words = tidy(element.getAttribute("alt"));
      if (words) current += ` (picture "${cut(words, NAME_CHARACTERS)}")`;
    }
    for (const child of childrenOf(element)) walk(child, inside);
    if (block) flush();
  };
  const outside = { shown: true, pointer: false, controlsOnly: false };
  const above = (inner) => inner.parentElement ?? inner.getRootNode().host ?? null;
  const holds = (outer, inner) => {
    for (let at = inner; at; at = above(at)) if (at === outer) return true;
    return false;
  };
  const shownAt = (x, y) => {
    let found = document.elementFromPoint(x, y);
    while (found?.shadowRoot) {
      const deeper = found.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === found) break;
      found = deeper;
    }
    return found;
  };
  const layerOf = (element) => {
    let layer = null;
    for (let at = element; at && at !== document.body; at = above(at))
      if (
        getComputedStyle(at).position === "fixed" ||
        at.matches("dialog[open], [aria-modal=true], [role=dialog], [role=alertdialog]")
      )
        layer = at;
    return layer;
  };
  const onTop = () => {
    if (prefix) return null;
    const layer = layerOf(shownAt(innerWidth / 2, innerHeight / 2));
    if (!layer) return null;
    const covers = everything(document.body).some((element) => {
      if (holds(layer, element) || !roleOf(element) || !sized(element)) return false;
      const box = element.getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const cover = layerOf(shownAt(x, y));
      return cover !== null && !holds(cover, element);
    });
    return covers ? layer : null;
  };
  if (document.body) {
    top = onTop();
    if (top) {
      lines.push("[on top of the page]");
      walk(top, outside);
      flush();
      lines.push("[the page under it]");
    }
    under = true;
    walk(document.body, outside);
  }
  flush();
  document.documentElement.setAttribute(lastNumber, String(counter));
  return lines.join("\n");
}

export function focusedRef({ attribute }) {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  if (!focused || focused === document.body) return { ref: null };
  if (focused.tagName === "IFRAME") return { ref: null, inFrame: true };
  return { ref: focused.closest(`[${attribute}]`)?.getAttribute(attribute) ?? null };
}

export function describedIn(text, ref) {
  const start = text.indexOf(`[${ref} `);
  const end = start < 0 ? -1 : text.indexOf("]", start);
  return end < 0 ? null : text.slice(start + ref.length + 2, end);
}

export function offsetAround(text, ref, limit) {
  const found = text.indexOf(`[${ref} `);
  if (found < 0 || text.length <= limit) return 0;
  const before = Math.max(0, Math.min(found - Math.floor(limit / 2), text.length - limit));
  return before === 0 ? 0 : text.indexOf("\n", before) + 1 || before;
}

export function onElement({ attribute, ref, step, text, checked, option, before }) {
  const WORDS_CHARACTERS = 120;
  const OPTIONS_CHARACTERS = 1200;
  const REFS_SHOWN = 8;
  const KEPT_AFTER_MS = 50;
  const SAME_PLACE_PX = 8;
  const TAKES_NO_ROOM = /[\u00ad\u200b\u2060]/g;
  const WRITTEN_AS = {
    date: "YYYY-MM-DD",
    time: "HH:MM",
    "datetime-local": "YYYY-MM-DDTHH:MM",
    month: "YYYY-MM",
    week: "YYYY-Www",
    color: "#rrggbb",
  };
  const tidy = (words) => (words ?? "").replace(TAKES_NO_ROOM, "").replace(/\s+/g, " ").trim();
  const find = (root) => {
    for (const candidate of root.querySelectorAll("*")) {
      if (candidate.getAttribute(attribute) === ref) return candidate;
      const inside = candidate.shadowRoot ? find(candidate.shadowRoot) : null;
      if (inside) return inside;
    }
    return null;
  };
  const above = (inner) => inner.parentElement ?? inner.getRootNode().host ?? null;
  const holds = (outer, inner) => {
    for (let at = inner; at; at = above(at)) if (at === outer) return true;
    return false;
  };
  const shownAt = (x, y) => {
    let found = document.elementFromPoint(x, y);
    while (found?.shadowRoot) {
      const deeper = found.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === found) break;
      found = deeper;
    }
    return found;
  };
  const written = (field) =>
    field.isContentEditable ? field.innerText : String(field.value ?? "");
  const focused = () => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return at;
  };
  const tookOver = () => {
    const field = focused();
    return !!field && tidy(text) !== "" && tidy(written(field)) === tidy(text);
  };
  const element = find(document);
  if (!element)
    return (step === "kept" || step === "enter") && tookOver()
      ? { focused: true }
      : { missing: true };
  const tag = element.tagName;
  const type = tag === "INPUT" ? element.type : "";
  const middle = () => {
    element.scrollIntoView({ block: "center", inline: "center" });
    const box = element.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, box };
  };
  const pressedThrough = (cover) => {
    if (getComputedStyle(cover).cursor !== "pointer") return false;
    let both = cover;
    while (both && !holds(both, element)) both = above(both);
    if (!both) return false;
    const whole = both.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    return (
      whole.left >= own.left - SAME_PLACE_PX &&
      whole.top >= own.top - SAME_PLACE_PX &&
      whole.right <= own.right + SAME_PLACE_PX &&
      whole.bottom <= own.bottom + SAME_PLACE_PX
    );
  };
  const underItsOwnRow = () => {
    const box = element.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const at = inView ? { x, y } : middle();
    const cover = shownAt(at.x, at.y);
    if (!cover || holds(element, cover) || holds(cover, element)) return {};
    return pressedThrough(cover) ? { behind: true } : {};
  };
  const changed = () => {
    element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return {};
  };
  const secret = type === "password";
  const held = () => written(element);
  const optionFor = () => {
    const options = [...element.options];
    const found = options.findIndex(
      (candidate) => !candidate.disabled && tidy(candidate.text) === tidy(text),
    );
    if (found >= 0) return { option: found };
    const listed = options.map((candidate) => `"${tidy(candidate.text)}"`).join(", ");
    return {
      problem: `no option has these words; the options are ${listed.slice(0, OPTIONS_CHARACTERS)}`,
    };
  };
  const ticks = type === "checkbox" || type === "radio";
  const ticked = () => (ticks ? element.checked : element.getAttribute("aria-checked") === "true");
  const steps = {
    tick: () => {
      if (!ticks && !element.hasAttribute("aria-checked"))
        return { problem: "this is not something to tick; give it text instead of checked" };
      if (element.disabled || element.getAttribute("aria-disabled") === "true")
        return { problem: "it is disabled" };
      if (ticked() === checked) return { done: true };
      if (!checked && (type === "radio" || element.getAttribute("role") === "radio"))
        return { problem: "a choice like this is undone by choosing another one" };
      return {};
    },
    holds: () => {
      if (checked !== undefined)
        return ticked() === checked ? {} : { lost: `it is still ${ticked() ? "" : "not "}ticked` };
      const now = tag === "SELECT" ? element.selectedOptions[0]?.text : held();
      const same = tag === "SELECT" ? tidy(now) === tidy(text) : (now === "") === (text === "");
      if (same) return {};
      const shown = secret
        ? "changed"
        : tidy(now) === ""
          ? "empty"
          : `"${tidy(now).slice(0, WORDS_CHARACTERS)}"`;
      return { lost: `the page did not keep these words, the field is now ${shown}` };
    },
    field: () => {
      if (type === "file") return { chooses: true };
      if (element.disabled) return { problem: "this field is disabled" };
      if (tag === "SELECT") return optionFor();
      const was = { before: secret ? "" : held() };
      if (tag !== "INPUT") return was;
      if (ticks) return { problem: `a ${type} takes click, or fill with checked, not text` };
      if (element.readOnly)
        return { problem: "this field is read-only; click it, the page fills it in itself" };
      const isNumber = type === "number" || type === "range";
      if (!isNumber && !WRITTEN_AS[type]) return was;
      const trial = element.cloneNode();
      trial.value = text;
      const written = type === "color" ? text.toLowerCase() : text;
      const taken = type === "number" ? trial.value !== "" : trial.value === written;
      if (text === "" || taken) return { ...was, exact: type !== "number" };
      const range = element.min && element.max ? ` ${element.min} to ${element.max}` : "";
      return { problem: `this field takes ${WRITTEN_AS[type] ?? `number${range}`}` };
    },
    enter: () => ({ focused: focused() === element || tookOver() }),
    kept: async () => {
      await new Promise((resolve) => setTimeout(resolve, KEPT_AFTER_MS));
      if (text === "" || !element.isConnected) return {};
      const words = held();
      if (words !== "" && (words !== before || tidy(words) === tidy(text))) return {};
      const { problem } = steps.inTheWay();
      const now = words === "" ? "empty" : `"${tidy(words).slice(0, WORDS_CHARACTERS)}"`;
      return {
        lost:
          problem ??
          `the page did not keep these words, the field is still ${secret ? "as it was" : now}`,
        covered: Boolean(problem),
      };
    },
    press: () => {
      if (type === "file") return { chooses: true };
      if (!ticks) return underItsOwnRow();
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      if (
        style.display !== "none" &&
        style.visibility === "visible" &&
        Number(style.opacity) > 0 &&
        box.width > 1 &&
        box.height > 1
      )
        return {};
      element.click();
      return { pressed: true };
    },
    inTheWay: () => {
      if (element.disabled || element.getAttribute("aria-disabled") === "true")
        return { problem: "it is disabled" };
      const { x, y, box } = middle();
      if (box.width === 0 || box.height === 0)
        return { problem: "it is not shown on the page now" };
      const top = shownAt(x, y);
      if (!top) return { problem: "it is outside the part of the page that can be shown" };
      if (holds(element, top) || holds(top, element)) return {};
      if (pressedThrough(top)) return { behind: true };
      const wholeOf = (part) => {
        let whole = part;
        while (above(whole) && !holds(above(whole), element)) whole = above(whole);
        return whole;
      };
      const described = (part) => {
        const cover = wholeOf(part);
        const refs = [cover, ...cover.querySelectorAll(`[${attribute}]`)]
          .map((inside) => inside.getAttribute(attribute))
          .filter(Boolean)
          .slice(0, REFS_SHOWN);
        return { words: tidy(cover.innerText).slice(0, WORDS_CHARACTERS), refs };
      };
      let { words, refs } = described(top);
      const middleOfScreen = shownAt(innerWidth / 2, innerHeight / 2);
      if (!words && refs.length === 0 && middleOfScreen && !holds(middleOfScreen, element))
        ({ words, refs } = described(middleOfScreen));
      return {
        problem: `something is on top of it${words ? `: "${words}"` : ""}${refs.length > 0 ? `, with ${refs.join(", ")} in it` : ""}`,
      };
    },
    point: () => {
      const { x, y } = middle();
      return { x, y };
    },
    click: () => {
      element.click();
      return {};
    },
    choose: () => {
      element.selectedIndex = option;
      return changed();
    },
    write: () => {
      element.value = text;
      return changed();
    },
    focus: () => {
      middle();
      element.focus();
      if (tag === "INPUT" || tag === "TEXTAREA") element.select();
      else if (element.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
      return {};
    },
  };
  return steps[step]();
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

export function elementAt({ x, y }) {
  let found = null;
  let root = document;
  for (;;) {
    const inner = root.elementFromPoint(x, y);
    if (!inner || inner === found) return found;
    found = inner;
    if (!inner.shadowRoot) return found;
    root = inner.shadowRoot;
  }
}

export function outFromUnder(element) {
  const inTheOpen = () => {
    const { left, top, width, height } = element.getBoundingClientRect();
    let shown = document.elementFromPoint(left + width / 2, top + height / 2);
    while (shown?.shadowRoot && !element.contains(shown)) {
      const inner = shown.shadowRoot.elementFromPoint(left + width / 2, top + height / 2);
      if (!inner || inner === shown) break;
      shown = inner;
    }
    return !!shown && (element.contains(shown) || shown.contains(element));
  };
  const { scrollX: x, scrollY: y } = window;
  if (inTheOpen()) return true;
  for (const block of ["center", "start", "end"]) {
    element.scrollIntoView({ block, inline: "nearest", behavior: "instant" });
    if (inTheOpen()) return true;
  }
  scrollTo({ left: x, top: y, behavior: "instant" });
  return false;
}

export function seenPart() {
  const { width, height, offsetLeft, offsetTop } = visualViewport;
  return { width, height, x: offsetLeft, y: offsetTop };
}

export function scrollsAlong(element) {
  const root = document.scrollingElement ?? document.documentElement;
  const along = { x: false, y: false };
  for (
    let at = element ?? root;
    at;
    at = at.assignedSlot ?? at.parentElement ?? at.getRootNode().host
  ) {
    const { overflowX, overflowY } = getComputedStyle(at);
    const scrolls = (overflow) =>
      at === root ? overflow !== "hidden" : overflow === "auto" || overflow === "scroll";
    along.x ||= at.scrollWidth > at.clientWidth && scrolls(overflowX);
    along.y ||= at.scrollHeight > at.clientHeight && scrolls(overflowY);
  }
  return along;
}

export function scrolledBy() {
  return { x: scrollX, y: scrollY };
}

export function upwards() {
  const nodes = [];
  for (let node = this; node; node = node.parentNode ?? node.host ?? node.defaultView)
    nodes.push(node);
  return nodes;
}

export function onceDrawn(limitMs) {
  if (performance.getEntriesByType("paint").length > 0) return null;
  const { domInteractive: readAt = 0 } = performance.getEntriesByType("navigation")[0] ?? {};
  const left = readAt === 0 ? limitMs : readAt + limitMs - performance.now();
  if (left <= 0) return null;
  return new Promise((resolve) => {
    const observer = new PerformanceObserver(() => {
      observer.disconnect();
      resolve(null);
    });
    observer.observe({ type: "paint", buffered: true });
    setTimeout(() => {
      observer.disconnect();
      resolve(null);
    }, left);
  });
}

export function onceDrawnAgain(limitMs) {
  return new Promise((resolve) => {
    setTimeout(resolve, limitMs);
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

export function insideFrame(element) {
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const sized = (shown, own) => Math.abs(shown - own) < 1;
  return {
    asDrawn: sized(box.width, element.offsetWidth) && sized(box.height, element.offsetHeight),
    x: box.x + element.clientLeft + Number.parseFloat(style.paddingLeft),
    y: box.y + element.clientTop + Number.parseFloat(style.paddingTop),
  };
}

export function pickerOf(element) {
  if (element.matches(":disabled")) return null;
  const { x, y, width, height } = element.getBoundingClientRect();
  const box = { x, y, width, height };
  if (element.tagName === "SELECT") {
    if (element.multiple || element.size > 1) return null;
    if (getComputedStyle(element).appearance === "base-select") return null;
    const options = [...element.options].flatMap((option, index) => {
      const group = option.parentElement?.tagName === "OPTGROUP" ? option.parentElement : null;
      if (option.hidden || group?.hidden) return [];
      return [
        {
          value: String(index),
          label: option.label.trim(),
          ...(group ? { group: group.label.trim() } : {}),
          disabled: option.disabled || Boolean(group?.disabled),
          selected: option.selected,
        },
      ];
    });
    return { kind: "choose", box, options };
  }
  if (element.tagName !== "INPUT" || element.readOnly) return null;
  if (!["date", "time", "datetime-local", "month"].includes(element.type)) return null;
  return { kind: element.type, box, value: element.value, min: element.min, max: element.max };
}

export function holdPickers(element) {
  const held = {
    asked: null,
    felt: false,
    pressed: false,
    scrolls: false,
    moved: false,
    undo: [],
  };
  const scrolls = () => {
    held.scrolls = true;
  };
  addEventListener("pointercancel", scrolls, true);
  held.undo.push(() => removeEventListener("pointercancel", scrolls, true));
  const felt = ({ clientX: x, clientY: y }) => {
    held.felt = { x, y };
  };
  addEventListener("pointerdown", felt, true);
  held.undo.push(() => removeEventListener("pointerdown", felt, true));
  const moved = () => {
    held.moved = true;
  };
  addEventListener("scroll", moved, true);
  held.undo.push(() => removeEventListener("scroll", moved, true));
  const stop = (event) => {
    held.pressed = true;
    event.preventDefault();
  };
  if (element)
    for (const type of ["mousedown", "click"]) {
      element.addEventListener(type, stop, { capture: true });
      held.undo.push(() => element.removeEventListener(type, stop, { capture: true }));
    }
  for (const kind of [HTMLInputElement, HTMLSelectElement]) {
    const { prototype } = kind;
    const own = prototype.showPicker;
    if (!own) continue;
    const instead = function () {
      const drawnByTheBrowser =
        this.tagName === "SELECT" ||
        ["date", "time", "datetime-local", "month"].includes(this.type);
      if (!drawnByTheBrowser) return own.call(this);
      held.asked = this;
    };
    prototype.showPicker = instead;
    held.undo.push(() => {
      if (prototype.showPicker === instead) prototype.showPicker = own;
    });
  }
  return held;
}

export function scrollsThePage(held) {
  return held.scrolls;
}

export function feltWithin(held, limitMs) {
  if (held.felt) return held.felt;
  return new Promise((resolve) => {
    addEventListener("pointerdown", () => resolve(held.felt), { capture: true, once: true });
    setTimeout(() => resolve(held.felt), limitMs);
  });
}

export function watchPointer(held) {
  held.pointed = null;
  if (held.watched) return;
  held.watched = true;
  const pointed = ({ clientX: x, clientY: y }) => {
    held.pointed = { x, y };
  };
  addEventListener("pointermove", pointed, true);
  held.undo.push(() => removeEventListener("pointermove", pointed, true));
}

export function pointedWithin(held, limitMs) {
  if (held.pointed) return held.pointed;
  return new Promise((resolve) => {
    addEventListener("pointermove", () => resolve(held.pointed), { capture: true, once: true });
    setTimeout(() => resolve(held.pointed), limitMs);
  });
}

export function feelAfresh(held) {
  Object.assign(held, { felt: false, scrolls: false, moved: false });
}

export function movedByNow(held) {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(held.moved)));
  });
}

export function pressedAfterLifting(held) {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(() => resolve(held.pressed)));
  });
}

export function releasePickers(held) {
  for (const undo of held.undo) undo();
  return held.asked;
}

export function paymentTarget(element) {
  const form = element.form ?? element.closest("form");
  if (!form) return { paysTo: null };
  const written = element.getAttribute("formaction") ?? form.getAttribute("action") ?? "";
  try {
    return { paysTo: new URL(written || document.URL, document.baseURI).href.split("#")[0] };
  } catch {
    return { paysTo: written };
  }
}
