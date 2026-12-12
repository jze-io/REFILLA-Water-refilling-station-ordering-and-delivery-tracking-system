/*
 * Shared helpers used by every page:
 *  - api():         calls the backend and handles errors and login tokens
 *  - requireRole(): sends the user back to the login page if not allowed
 *  - el():          builds HTML elements safely (no innerHTML with user data)
 *  - formatting helpers for money, dates and statuses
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

  const response = await fetch(path, { method, headers, body });
  const data = await response.json().catch(() => null);

  // Token expired or invalid: go back to login (but not while logging in).
  if (response.status === 401 && path !== "/api/auth/login") {
    logout();
  }
  if (!response.ok) throw new Error(errorMessage(data, response.status));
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

/** Show a message in a `.message` box. kind = "error" or "ok". */
function showMessage(box, text, kind = "error") {
  box.className = `message ${kind}`;
  box.textContent = text;
}

// ---------- Formatting ----------

const STATUS_LABELS = {
  placed: "Placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

function statusBadge(status) {
  return el("span", { class: `badge ${status}` }, STATUS_LABELS[status] || status);
}

const peso = new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" });
function money(value) {
  return peso.format(Number(value));
}

/** "2026-12-12" -> "Sat, Dec 12". Parsed as a LOCAL date to avoid timezone shifts. */
function formatDate(isoDate) {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
  });
}

/** Today's date as "YYYY-MM-DD" in the browser's timezone. */
function todayISO() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Fill the top bar with the user's name and wire up the logout button. */
function setupTopbar(user) {
  document.getElementById("who").textContent = `${user.full_name} (${user.role})`;
  document.getElementById("logout").addEventListener("click", logout);
}
