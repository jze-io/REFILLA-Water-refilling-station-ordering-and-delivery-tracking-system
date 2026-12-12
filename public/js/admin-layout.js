/*
 * admin-layout.js - the menu shared by the four admin pages
 * (Dashboard, Orders, Drivers, Activity log). Customer and driver pages
 * keep their simple top header and don't load this file.
 *
 * Load it after api.js and before the page's own script. It builds:
 *   - a "Skip to main content" link,
 *   - a top bar with a menu button (only visible on phones and tablets),
 *   - the sidebar: brand, menu links, "Driver view", user card + Log out.
 * The page says which link is current with <body data-page="orders">, and
 * its short title for the phone top bar with data-title="Orders".
 *
 * Wide screens (over 1000px): the sidebar is always on the left.
 * Smaller screens: it slides in as a drawer. While the drawer is open,
 * Escape / the close button / a tap on the dark backdrop closes it, Tab stays
 * inside it, and the page behind doesn't scroll.
 *
 * Everything is built with el() / icon(), never from HTML strings.
 */

const ADMIN_PAGES = [
  { page: "dashboard", href: "/admin.html", icon: "grid", label: "Dashboard", badgeId: "nav-count-verify", badgeLabel: "payments to check" },
  { page: "orders", href: "/admin-orders.html", icon: "list", label: "Orders" },
  { page: "drivers", href: "/admin-drivers.html", icon: "users", label: "Drivers", metaId: "nav-duty-meta" },
  { page: "activity", href: "/admin-activity.html", icon: "activity", label: "Activity log" },
];

/** The round 5-gallon bottle logo (same drawing as the header logo). */
function brandMark() {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "brand-mark");
  svg.setAttribute("viewBox", "-4 -2 108 154");
  svg.setAttribute("aria-hidden", "true");
  const parts = [
    ["path", { class: "glass", d: JUG_PATH }],
    ["path", { class: "water", d: "M8 92c14-6 28-6 42 0s28 6 42 0v46a10 10 0 0 1-10 10H18a10 10 0 0 1-10-10z" }],
    ["path", { class: "rib", d: "M8 54h84M8 80h84M8 126h84" }],
    ["path", { class: "jug", d: JUG_PATH }],
    ["rect", { class: "cap", x: 38, y: 0, width: 24, height: 15, rx: 4 }],
  ];
  for (const [tag, attrs] of parts) {
    const shape = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}

const currentAdminPage = document.body.dataset.page;

// ---------- Build the menu ----------

const menuButton = el("button", {
  type: "button", class: "menu-btn", id: "menu-button",
  "aria-label": "Open menu", "aria-expanded": "false", "aria-controls": "sidebar",
}, icon("menu"));

const topbar = el("header", { class: "topbar" },
  menuButton,
  el("a", { class: "brand", href: "/admin.html" }, brandMark(), el("span", { class: "brand-name" }, "Refilla")),
  el("span", { class: "topbar-title" }, document.body.dataset.title || "Admin"),
);

function navLink(item) {
  const current = item.page === currentAdminPage;
  return el("li", {},
    el("a", { class: "side-link", href: item.href, "aria-current": current ? "page" : null },
      icon(item.icon),
      el("span", { class: "side-text" }, item.label, item.metaId && el("span", { class: "side-meta", id: item.metaId })),
      item.badgeId && el("span", { class: "nav-badge", id: item.badgeId, hidden: true }),
    ),
  );
}

const menuCloseButton = el("button", { type: "button", class: "sidebar-close", id: "menu-close", "aria-label": "Close menu" }, icon("x"));

const sidebar = el("div", { class: "sidebar", id: "sidebar" },
  el("div", { class: "sidebar-head" },
    el("a", { class: "brand", href: "/admin.html" },
      brandMark(),
      el("span", { class: "brand-name" }, "Refilla", el("small", {}, "Station admin")),
    ),
    menuCloseButton,
  ),
  el("nav", { class: "side-nav", "aria-label": "Admin menu" },
    el("span", { class: "side-label", "aria-hidden": "true" }, "Station"),
    el("ul", {}, ADMIN_PAGES.map(navLink)),
    el("span", { class: "side-label", "aria-hidden": "true" }, "Other views"),
    el("ul", {},
      el("li", {}, el("a", { class: "side-link", href: "/driver.html" }, icon("truck"), el("span", { class: "side-text" }, "Driver view"))),
    ),
  ),
  el("div", { class: "sidebar-foot" },
    el("div", { class: "user-card" },
      el("span", { class: "avatar", id: "avatar", "aria-hidden": "true" }),
      el("span", { class: "who-text" }, el("span", { id: "who" }), el("span", { class: "role-pill", id: "who-role" })),
    ),
    el("button", { type: "button", id: "logout", class: "btn-logout" }, icon("logout"), "Log out"),
  ),
);

const sidebarBackdrop = el("div", { class: "sidebar-backdrop", id: "sidebar-backdrop", hidden: true });

document.body.classList.add("admin-shell");
document.body.prepend(
  el("a", { class: "skip-link", href: "#main" }, "Skip to main content"),
  topbar,
  sidebar,
  sidebarBackdrop,
);

// ---------- Drawer behaviour (phones and tablets) ----------

// Same width as the CSS breakpoint where the sidebar turns into a drawer.
const drawerQuery = window.matchMedia("(max-width: 1000px)");

function isDrawerOpen() {
  return sidebar.classList.contains("is-open");
}

/** Everything in the drawer that can take keyboard focus, in order. */
function drawerFocusables() {
  const all = sidebar.querySelectorAll("a[href], button:not([disabled])");
  return [...all].filter((node) => node.getClientRects().length > 0);
}

/** Make the rest of the page unclickable and hidden from screen readers (or undo it). */
function setPageInert(on) {
  for (const child of document.body.children) {
    if (child === sidebar || child === sidebarBackdrop) continue;
    if (child.tagName === "SCRIPT" || child.tagName === "DIALOG" || child.classList.contains("toasts")) continue;
    child.inert = on;
  }
}

function openDrawer() {
  if (!drawerQuery.matches || isDrawerOpen()) return;
  sidebar.classList.add("is-open");
  sidebarBackdrop.hidden = false;
  document.body.classList.add("drawer-open");
  menuButton.setAttribute("aria-expanded", "true");
  setPageInert(true);
  // Focus the current page's link (or the first link).
  (sidebar.querySelector(".side-link[aria-current='page']") || sidebar.querySelector(".side-link")).focus();
}

/** Close the drawer. By default focus goes back to the menu button. */
function closeDrawer({ returnFocus = true } = {}) {
  if (!isDrawerOpen()) return;
  sidebar.classList.remove("is-open");
  sidebarBackdrop.hidden = true;
  document.body.classList.remove("drawer-open");
  menuButton.setAttribute("aria-expanded", "false");
  setPageInert(false);
  if (returnFocus) menuButton.focus();
}

menuButton.addEventListener("click", () => (isDrawerOpen() ? closeDrawer() : openDrawer()));
menuCloseButton.addEventListener("click", () => closeDrawer());
sidebarBackdrop.addEventListener("click", () => closeDrawer());
sidebar.querySelectorAll(".side-link").forEach((link) => link.addEventListener("click", () => closeDrawer({ returnFocus: false })));

document.addEventListener("keydown", (event) => {
  if (!isDrawerOpen()) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeDrawer();
    return;
  }
  // Keep Tab / Shift+Tab inside the drawer by wrapping around at the ends.
  if (event.key === "Tab") {
    const items = drawerFocusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const outside = !sidebar.contains(document.activeElement);
    if (event.shiftKey && (document.activeElement === first || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  }
});

// If the window gets wide while the drawer is open, the sidebar is simply shown in place.
drawerQuery.addEventListener("change", () => {
  if (!drawerQuery.matches) closeDrawer({ returnFocus: false });
});

// ---------- Small counters in the menu ----------

/**
 * Show a number badge next to a menu item: setNavCount("nav-count-verify", 3, "payments to check").
 * It hides itself at zero. `label` is read by screen readers after the number.
 */
function setNavCount(id, count, label) {
  const badge = document.getElementById(id);
  if (!badge) return;
  badge.hidden = !count;
  badge.replaceChildren(String(count), el("span", { class: "visually-hidden" }, ` ${label}`));
}

/** "2 on duty" under the Drivers link. */
function setDutyMeta(onDutyCount) {
  const meta = document.getElementById("nav-duty-meta");
  if (meta) meta.textContent = `${onDutyCount} on duty`;
}

// Fill the counters (the Dashboard and Drivers pages update them again with their own data).
if (Session.user && Session.user.role === "admin") {
  api("/api/admin/dashboard")
    .then((data) => setNavCount("nav-count-verify", data.payments_to_verify, "payments to check"))
    .catch(() => { /* the badge is a nice extra; ignore errors */ });
  api("/api/admin/drivers")
    .then((list) => setDutyMeta(list.filter((d) => d.is_on_duty).length))
    .catch(() => {});
}
