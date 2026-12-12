/*
 * Shared helpers used by every page:
 *  - api():           calls the backend and handles errors and login tokens
 *  - requireRole():   sends the user back to the login page if not allowed
 *  - el(), icon():    build HTML/SVG elements safely (no innerHTML with user data)
 *  - toast(), confirmDialog(), withBusy(): feedback for the user
 *  - formatting helpers for money, dates, times and statuses
 */

// ---------- Login state (kept in the browser's localStorage) ----------

const Session = {
  get token() { return localStorage.getItem("token"); },
  get user() { return JSON.parse(localStorage.getItem("user") || "null"); },
  save(loginResponse) {
    localStorage.setItem("token", loginResponse.access_token);
    localStorage.setItem("user", JSON.stringify(loginResponse.user));
  },
  clear() {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
  },
};

/** Each role's home page. */
const HOME_PAGE = {
  customer: "/customer.html",
  driver: "/driver.html",
  admin: "/admin.html",
};

function logout() {
  Session.clear();
  window.location.href = "/";
}

/** Redirect to the login page unless the logged-in user has one of `roles`. */
function requireRole(...roles) {
  const user = Session.user;
  if (!Session.token || !user || !roles.includes(user.role)) {
    logout();
    throw new Error("redirecting to login");
  }
  return user;
}

// ---------- Calling the API ----------

/** Turn FastAPI's error body into a readable sentence. */
function errorMessage(body, status) {
  if (!body || !body.detail) return `Request failed (${status})`;
  if (typeof body.detail === "string") return body.detail;
  // 422 validation errors: a list like [{loc: [...], msg: "..."}]
  return body.detail.map((e) => `${e.loc[e.loc.length - 1]}: ${e.msg}`).join("; ");
}

/**
 * Call the backend. Example:
 *   const orders = await api("/api/orders");
 *   await api("/api/orders", { method: "POST", json: { quantity: 2, ... } });
 * Throws an Error with a readable message if the request fails.
 */
async function api(path, { method = "GET", json, form } = {}) {
  const headers = {};
  if (Session.token) headers.Authorization = `Bearer ${Session.token}`;

  let body;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form !== undefined) {
    body = new URLSearchParams(form); // sent as a regular HTML form
  }

  let response;
  try {
    response = await fetch(path, { method, headers, body });
  } catch {
    // fetch() itself only fails when the server can't be reached at all.
    throw new Error("Can't reach the station's server. Check your internet connection and try again.");
  }
  const data = await response.json().catch(() => null);

  // Token expired or invalid: go back to login (but not while logging in).
  if (response.status === 401 && path !== "/api/auth/login") {
    logout();
  }
  if (!response.ok) {
    const error = new Error(errorMessage(data, response.status));
    error.status = response.status; // e.g. 401, 409, 422 (lets a page react to specific problems)
    error.detail = data ? data.detail : null;
    throw error;
  }
  return data;
}

// ---------- Building HTML safely ----------

/**
 * Create an element: el("button", { class: "small", onclick: fn }, "Click me")
 * Text children are added as text, never parsed as HTML, so customer-entered
 * addresses or notes can't inject scripts into the page (XSS).
 */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

/*
 * Small line icons (24x24, drawn with strokes). Each value is the "d"
 * attribute of one SVG <path>. These are fixed strings written here, never
 * user data, so building them is safe.
 */
const ICONS = {
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.96.4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.85.6 2.8.7a2 2 0 0 1 1.7 2z",
  navigate: "M3 11l19-9-9 19-2-8-8-2z",
  pin: "M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  check: "M20 6L9 17l-5-5",
  x: "M18 6L6 18M6 6l12 12",
  refresh: "M21 12a9 9 0 1 1-2.6-6.4L21 8M21 3v5h-5",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
  "chevron-left": "M15 18l-6-6 6-6",
  "chevron-right": "M9 18l6-6-6-6",
  truck: "M1 4h14v12H1zM15 8h4l3 3.5V16h-7zM5.5 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM18.5 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  calendar: "M4 5h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM16 3v4M8 3v4M3 10h18",
  eye: "M1 12s4-7.5 11-7.5S23 12 23 12s-4 7.5-11 7.5S1 12 1 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  "eye-off": "M17.9 17.9A10.1 10.1 0 0 1 12 19.5C5 19.5 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 4.7A9.1 9.1 0 0 1 12 4.5c7 0 11 7.5 11 7.5a18.5 18.5 0 0 1-2.2 3.2M14.1 14.1a3 3 0 1 1-4.2-4.2M1 1l22 22",
  alert: "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 16v-4M12 8h.01",
  drop: "M12 2.7s-6.5 7.1-6.5 11.8a6.5 6.5 0 0 0 13 0C18.5 9.8 12 2.7 12 2.7z",
  cash: "M2 6h20v12H2zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM6 12h.01M18 12h.01",
  note: "M4 4h16v11l-5 5H4zM15 20v-5h5",
  user: "M20 21a8 8 0 0 0-16 0M12 3a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9z",
  inbox: "M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z",
  box: "M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  mail: "M3 5h18v14H3zM3 6l9 7 9-7",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2",
  "check-circle": "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM8 12.5l2.7 2.7L16 9.8",
  circle: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z",
};

/** Return an <svg> icon element, e.g. icon("phone"). */
function icon(name, className = "icon") {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", ICONS[name] || "");
  svg.append(path);
  return svg;
}

/** Fill every <span data-icon="name"></span> in the static HTML with its icon. */
function fillIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((spot) => {
    spot.replaceWith(icon(spot.dataset.icon, spot.className ? `icon ${spot.className}` : "icon"));
  });
}
fillIcons();

// ---------- Feedback for the user ----------

/** Show a message in a `.message` box next to a form. kind = "error" or "ok". */
function showMessage(box, text, kind = "error") {
  box.className = `message ${kind}`;
  box.textContent = text;
}

/** Clear a `.message` box. */
function clearMessage(box) {
  box.className = "message";
  box.textContent = "";
}

// One shared area for toasts. aria-live makes screen readers announce new ones.
const toastArea = el("div", { class: "toasts", "aria-live": "polite", "aria-atomic": "false" });
document.body.append(toastArea);

/**
 * A small pop-up note in the corner that disappears by itself.
 * kind = "ok" (default) or "error". It never blocks the page.
 */
function toast(text, kind = "ok") {
  const item = el("div", { class: `toast ${kind}` },
    icon(kind === "error" ? "alert" : "check"),
    el("span", { class: "toast-text" }, text),
  );
  const close = () => {
    if (!item.isConnected) return;
    item.classList.add("is-leaving");
    setTimeout(() => item.remove(), 200);
  };
  const closeButton = el("button", { type: "button", class: "toast-close", "aria-label": "Dismiss", onclick: close }, icon("x"));
  item.append(closeButton);
  toastArea.append(item);
  setTimeout(close, kind === "error" ? 8000 : 4500); // errors stay a bit longer
}

/**
 * An accessible "Are you sure?" dialog that replaces window.confirm().
 * Returns a Promise that resolves to true (confirmed) or false (cancelled).
 *   if (await confirmDialog({ title: "Cancel order #5?", danger: true })) { ... }
 * Escape, clicking outside the box, or the cancel button all mean "no".
 */
function confirmDialog({ title, message = "", confirmLabel = "Yes", cancelLabel = "Go back", danger = false }) {
  return new Promise((resolve) => {
    const returnFocusTo = document.activeElement;
    const titleId = `dialog-title-${Date.now()}`;
    const textId = `${titleId}-text`;
    const cancelButton = el("button", { type: "button", class: "btn btn-secondary" }, cancelLabel);
    const okButton = el("button", { type: "button", class: `btn ${danger ? "btn-danger" : "btn-primary"}` }, confirmLabel);

    const dialog = el("dialog", { class: "dialog", "aria-labelledby": titleId, "aria-describedby": textId },
      el("div", { class: "dialog-body" },
        el("div", { class: danger ? "dialog-icon danger" : "dialog-icon" }, icon(danger ? "alert" : "info")),
        el("h2", { id: titleId }, title),
        el("p", { id: textId }, message),
        el("div", { class: "dialog-actions" }, cancelButton, okButton),
      ),
    );

    let finished = false;
    function finish(answer) {
      if (finished) return;
      finished = true;
      dialog.close();
      dialog.remove();
      if (returnFocusTo && returnFocusTo.isConnected) returnFocusTo.focus();
      resolve(answer);
    }
    cancelButton.addEventListener("click", () => finish(false));
    okButton.addEventListener("click", () => finish(true));
    // The browser fires "cancel" when Escape is pressed.
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); finish(false); });
    // A click directly on the <dialog> (not its inner box) is a click on the backdrop.
    dialog.addEventListener("click", (event) => { if (event.target === dialog) finish(false); });

    document.body.append(dialog);
    dialog.showModal();
    cancelButton.focus(); // the safe choice is focused first
  });
}

/** True while a confirmation dialog is open (used to pause auto-refresh). */
function dialogIsOpen() {
  return Boolean(document.querySelector("dialog[open]"));
}

/**
 * Run `task` while `button` shows a spinner and is disabled, so it can't be
 * clicked twice. Returns whatever `task` returns (errors are passed on).
 *   await withBusy(button, "Saving…", () => api(...));
 */
async function withBusy(button, busyLabel, task) {
  const original = [...button.childNodes];
  button.style.minWidth = `${button.offsetWidth}px`; // keep the width steady
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.replaceChildren(el("span", { class: "spinner", "aria-hidden": "true" }), busyLabel);
  try {
    return await task();
  } finally {
    // The list may have been redrawn already; only restore buttons still on the page.
    if (button.isConnected) {
      button.replaceChildren(...original);
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.style.minWidth = "";
    }
  }
}

/** True when the user is typing somewhere (auto-refresh must not redraw then). */
function userIsTyping() {
  const tag = document.activeElement?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Grey placeholder cards shown while a list is loading. */
function skeletonCards(count) {
  return Array.from({ length: count }, () =>
    el("div", { class: "card skeleton-card", "aria-hidden": "true" },
      el("span", { class: "skeleton skeleton-line lg w40" }),
      el("span", { class: "skeleton skeleton-line w80" }),
      el("span", { class: "skeleton skeleton-line w60" }),
      el("span", { class: "skeleton skeleton-bar" }),
    ),
  );
}

/** Outline of a round 5-gallon bottle in a 100 x 150 box (cap drawn separately). */
const JUG_PATH = "M43 15h14v11c0 3 9 4 20 7c10 3 15 7 15 14v91a10 10 0 0 1-10 10H18a10 10 0 0 1-10-10V47c0-7 5-11 15-14c11-3 20-4 20-7z";

/**
 * A friendly "nothing here" block with a bottle drawing, a title, a hint and an
 * optional button: emptyState("No orders yet", "…", { label: "…", onclick })
 */
function emptyState(title, text, action) {
  const NS = "http://www.w3.org/2000/svg";
  const art = document.createElementNS(NS, "svg");
  art.setAttribute("viewBox", "-4 -2 130 154");
  art.setAttribute("class", "empty-art");
  art.setAttribute("aria-hidden", "true");
  // [element, attributes]: a round 5-gallon bottle with a little water left
  // and a falling drop (same bottle shape as the header logo).
  const shapes = [
    ["path", { class: "glass", d: JUG_PATH }],
    ["path", { class: "water", d: "M8 112c14-6 28-6 42 0s28 6 42 0v26a10 10 0 0 1-10 10H18a10 10 0 0 1-10-10z" }],
    ["path", { class: "rib", d: "M8 54h84M8 80h84M8 126h84" }],
    ["path", { class: "jug", d: JUG_PATH }],
    ["rect", { class: "cap", x: 38, y: 0, width: 24, height: 15, rx: 4 }],
    ["path", { class: "drop", d: "M112 8s-8 9-8 14.5a8 8 0 0 0 16 0C120 17 112 8 112 8z" }],
  ];
  for (const [tag, attrs] of shapes) {
    const shape = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    art.append(shape);
  }
  return el("div", { class: "empty-state" },
    art,
    el("h3", {}, title),
    text && el("p", {}, text),
    action && el("button", { type: "button", class: "btn btn-secondary", onclick: action.onclick }, action.label),
  );
}

// ---------- Formatting ----------

const STATUS_LABELS = {
  placed: "Placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

/** A colored status chip. The text label is always there (never color only). */
function statusBadge(status) {
  return el("span", { class: `badge ${status}` },
    el("span", { class: "badge-dot", "aria-hidden": "true" }),
    STATUS_LABELS[status] || status,
  );
}

/**
 * Containers are counted in "gallons" (each is a round 5-gallon bottle).
 * gallons(1) -> "1 gallon", gallons(3) -> "3 gallons".
 */
function gallons(count) {
  return `${count} gallon${Number(count) === 1 ? "" : "s"}`;
}

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
function money(value) {
  return peso.format(Number(value));
}

/** "2026-12-12" -> "Sat, Dec 12". Parsed as a LOCAL date to avoid timezone shifts. */
function formatDate(isoDate, options = { weekday: "short", month: "short", day: "numeric" }) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, options);
}

/** Today's date as "YYYY-MM-DD" in the browser's timezone. */
function todayISO() {
  return toISODate(new Date());
}

function toISODate(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** "2026-12-12" plus `days` (can be negative) -> "2026-12-13". */
function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return toISODate(new Date(y, m - 1, d + days));
}

/** "Today", "Tomorrow", "Yesterday" or null for other dates. */
function relativeDay(isoDate) {
  const today = todayISO();
  if (isoDate === today) return "Today";
  if (isoDate === addDays(today, 1)) return "Tomorrow";
  if (isoDate === addDays(today, -1)) return "Yesterday";
  return null;
}

/**
 * Turn an API timestamp into a Date. The server saves times in UTC; with
 * SQLite the "Z" (UTC marker) is dropped, so a time without one is UTC too.
 */
function parseTimestamp(value) {
  if (!value) return null;
  const hasZone = /([zZ]|[+-]\d\d:?\d\d)$/.test(value);
  return new Date(hasZone ? value : `${value}Z`);
}

/** "9:05 AM" for today, "Dec 11, 9:05 AM" for other days, "" if missing. */
function formatTime(value) {
  const date = parseTimestamp(value);
  if (!date) return "";
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (toISODate(date) === todayISO()) return time;
  return `${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${time}`;
}

/** "8:00 AM - 10:00 AM" -> "8:00 AM – 10:00 AM" (nicer dash, no line break inside a time). */
function slotText(slot) {
  // The non-breaking space (\u00A0) keeps "12:00" and "PM" on the same line.
  return slot.label.replace(" - ", " – ").replace(/ (AM|PM)/g, "\u00A0$1");
}

/** Fill the header with the user's name, role and initials; wire up logout. */
function setupTopbar(user) {
  document.getElementById("who").textContent = user.full_name;
  const role = document.getElementById("who-role");
  if (role) role.textContent = user.role;
  const avatar = document.getElementById("avatar");
  if (avatar) {
    const initials = user.full_name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("");
    avatar.textContent = initials.toUpperCase();
    avatar.title = `${user.full_name} (${user.role})`;
  }
  document.getElementById("logout").addEventListener("click", logout);
}
