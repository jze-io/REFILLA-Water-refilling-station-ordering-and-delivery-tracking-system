/*
 * Admin "Activity log" page: every recorded action as a readable sentence,
 * newest first, with a filter by type and by order number. "Load more"
 * fetches the next page. Filters are kept in the address bar
 * (?action=payment_verified&order_id=12).
 */

const user = requireRole("admin");
setupTopbar(user);

const PAGE_SIZE = 40;
const form = document.getElementById("activity-filters");
const actionSelect = document.getElementById("a-action");
const orderInput = document.getElementById("a-order");
const listBox = document.getElementById("activity");
const message = document.getElementById("message");
const loadMoreButton = document.getElementById("load-more");

let loaded = 0;
let total = 0;
let latestRequest = 0;

function params() {
  const p = new URLSearchParams();
  if (actionSelect.value) p.set("action", actionSelect.value);
  const orderId = orderInput.value.replace(/\D/g, "");
  if (orderId) p.set("order_id", orderId);
  return p;
}

function readUrl() {
  const p = new URLSearchParams(location.search);
  const action = p.get("action");
  if (action && [...actionSelect.options].some((o) => o.value === action)) actionSelect.value = action;
  const orderId = (p.get("order_id") || "").replace(/\D/g, "");
  if (orderId) orderInput.value = orderId;
}

function renderCount() {
  document.getElementById("activity-count").textContent = total
    ? `Showing ${loaded} of ${total}`
    : "";
  loadMoreButton.hidden = loaded >= total;
}

async function load({ append = false } = {}) {
  const query = params();
  query.set("limit", String(PAGE_SIZE));
  query.set("offset", String(append ? loaded : 0));
  const requestId = ++latestRequest;
  if (!append) listBox.replaceChildren(...Array.from({ length: 6 }, () =>
    el("li", { class: "activity-item", "aria-hidden": "true" }, el("span", { class: "skeleton skeleton-line w80" }))));
  try {
    const page = await api(`/api/admin/activity?${query}`);
    if (requestId !== latestRequest) return;
    total = page.total;
    clearMessage(message);
    const items = page.items.map((entry) => activityItem(entry));
    if (append) {
      listBox.append(...items);
      loaded += items.length;
      // Keyboard users continue from the first new entry.
      if (items[0]) {
        items[0].setAttribute("tabindex", "-1");
        items[0].focus();
      }
    } else {
      loaded = items.length;
      listBox.replaceChildren(...(items.length ? items : [el("li", { class: "activity-empty" },
        emptyState("Nothing recorded", "No activity matches this filter yet.",
          query.has("action") || query.has("order_id") ? { label: "Show all activity", onclick: clearFilters } : null))]));
    }
    renderCount();
  } catch (err) {
    if (requestId !== latestRequest) return;
    showMessage(message, `Couldn't load the activity log: ${err.message}`);
    if (!append) listBox.replaceChildren();
  } finally {
    listBox.setAttribute("aria-busy", "false");
  }
}

function apply() {
  const query = params().toString();
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
  load();
}

function clearFilters() {
  actionSelect.value = "";
  orderInput.value = "";
  apply();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  apply();
});
actionSelect.addEventListener("change", apply);
document.getElementById("clear-activity").addEventListener("click", clearFilters);
loadMoreButton.addEventListener("click", () => withBusy(loadMoreButton, "Loading…", () => load({ append: true })));

readUrl();
load();
