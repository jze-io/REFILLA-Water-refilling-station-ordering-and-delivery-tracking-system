/*
 * Admin dashboard: the day's numbers, orders waiting for confirmation (any
 * date), the day's orders, and stock management.
 *
 * Customers pay by GCash first. An order can only be confirmed after the
 * admin checked its payment ("Check payment" -> Verify), so the queue shows
 * each order's payment state and the next step for it.
 */

const user = requireRole("admin");
setupTopbar(user);

const message = document.getElementById("message");
const dayInput = document.getElementById("day");
const todayButton = document.getElementById("today");
const refreshButton = document.getElementById("refresh");
const pendingBody = document.getElementById("pending");
const dayBody = document.getElementById("day-orders");
const restockForm = document.getElementById("restock-form");
const restockInput = document.getElementById("restock-qty");
const countForm = document.getElementById("count-form");
const setFullInput = document.getElementById("set-full");
const setEmptyInput = document.getElementById("set-empty");

const LOW_STOCK = 20; // fewer full gallons than this shows a warning
// The bottle gauge's liquid is moved between these two heights (SVG units,
// the bottle is drawn in a 100 x 150 box):
const GAUGE_EMPTY_Y = 150; // liquid fully below the bottle
const GAUGE_FULL_Y = 26;   // liquid up into the bottle's shoulders

const FILTERS = [
  { value: "all", label: "All" },
  { value: "placed", label: "Placed" },
  { value: "confirmed", label: "Confirmed" },
  { value: "out_for_delivery", label: "Out" },
  { value: "delivered", label: "Delivered" },
  { value: "cancelled", label: "Cancelled" },
];

let dashboard = null;       // last /api/admin/dashboard response
let statusFilter = "all";
let countsEdited = false;   // true once the admin types in "Correct the counts"
let actionRunning = false;  // pauses auto-refresh while a request runs
let latestRequest = 0;      // ignores slow, outdated responses (see loadAll)

dayInput.value = todayISO();

// ---------- Small helpers ----------

function emptyRow(columns, content) {
  return el("tr", {}, el("td", { colspan: columns, class: "empty-cell" }, content));
}

/** Grey placeholder rows while a table is loading. */
function skeletonRows(columns, count) {
  return Array.from({ length: count }, () =>
    el("tr", { "aria-hidden": "true" },
      Array.from({ length: columns }, () => el("td", {}, el("span", { class: "skeleton skeleton-line" })))),
  );
}

/**
 * Run one admin action with a busy button. Success shows a toast; errors go
 * to `errorBox` (an inline message next to a form) or to a toast.
 * Returns true if it worked. The caller reloads the data afterwards.
 */
async function act(button, busyLabel, request, successText, errorBox = null) {
  actionRunning = true;
  try {
    await withBusy(button, busyLabel, request);
    toast(successText);
    return true;
  } catch (err) {
    if (errorBox) showMessage(errorBox, err.message);
    else toast(err.message, "error");
    return false;
  } finally {
    actionRunning = false;
  }
}

function setStatus(orderId, status) {
  return api(`/api/orders/${orderId}/status`, { method: "PATCH", json: { status } });
}

// ---------- Confirm / Cancel ----------

async function confirmOrder(order, button) {
  await act(button, "Confirming…", () => setStatus(order.id, "confirmed"),
    `Order #${order.id} confirmed. ${order.total_quantity} full gallon${order.total_quantity === 1 ? "" : "s"} taken from stock.`);
  await loadAll();
}

async function cancelOrder(order, button) {
  let stockNote = order.status === "confirmed"
    ? `Its ${order.total_quantity} full gallon${order.total_quantity === 1 ? "" : "s"} will go back into stock.`
    : "The customer will see it as cancelled.";
  if (["submitted", "verified"].includes(order.payment_status)) {
    stockNote += ` The customer already paid by GCash, so it will be marked "refund needed".`;
  }
  const ok = await confirmDialog({
    title: `Cancel order #${order.id}?`,
    message: `${order.customer.full_name}: ${gallons(order.total_quantity)} for ${formatDate(order.delivery_date)}, ` +
      `${slotText(order.time_slot)}. ${stockNote}`,
    confirmLabel: "Cancel order",
    cancelLabel: "Keep order",
    danger: true,
  });
  if (!ok) return;
  await act(button, "Cancelling…", () => setStatus(order.id, "cancelled"), `Order #${order.id} was cancelled.`);
  await loadAll();
}

/**
 * The next step for an order, shown only when an admin may do it:
 * Check payment (payment sent) -> Confirm (payment verified) -> ...
 * Unpaid orders get a note instead, because the customer must pay first.
 */
function adminActions(order) {
  const buttons = [];
  let note = null;
  if (order.status === "placed") {
    if (order.payment_status === "submitted") {
      buttons.push(el("button", {
        type: "button", class: "btn btn-warn btn-sm", "aria-label": `Check the payment for order #${order.id}`,
        onclick: () => openPaymentReview(order, { onDone: () => loadAll() }),
      }, icon("wallet"), "Check payment"));
    } else if (order.payment_status === "verified") {
      buttons.push(el("button", {
        type: "button", class: "btn btn-primary btn-sm", "aria-label": `Confirm order #${order.id}`,
        onclick: (event) => confirmOrder(order, event.currentTarget),
      }, icon("check"), "Confirm"));
    } else {
      note = el("span", { class: "wait-note" }, icon("clock"),
        order.payment_status === "rejected" ? "Waiting for the customer to pay again" : "Waiting for customer's payment");
    }
  }
  if (order.refund_status === "needed") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-secondary btn-sm", "aria-label": `Mark order #${order.id} as refunded`,
      onclick: (event) => markRefunded(order, event.currentTarget, () => loadAll()),
    }, icon("undo"), "Mark refunded"));
  }
  if (order.status === "placed" || order.status === "confirmed") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-ghost-danger btn-sm", "aria-label": `Cancel order #${order.id}`,
      onclick: (event) => cancelOrder(order, event.currentTarget),
    }, "Cancel"));
  }
  return el("td", { class: "actions-cell c-actions" },
    note,
    buttons.length > 0 && el("div", { class: "row-actions" }, buttons));
}

// ---------- Waiting for confirmation (all dates) ----------

function pendingRow(order) {
  const today = todayISO();
  const relative = relativeDay(order.delivery_date);
  const isPast = order.delivery_date < today;
  const latest = latestPayment(order);
  return el("tr", { class: `is-placed pay-row-${order.payment_status}` },
    el("td", { class: "id c-id" }, `#${order.id}`),
    el("td", { "data-label": "Delivery", class: "c-when" },
      el("span", { class: "when" },
        el("span", { class: "strong" }, formatDate(order.delivery_date)),
        relative && el("span", { class: isPast ? "day-tag warn" : "day-tag" }, relative),
        isPast && !relative && el("span", { class: "day-tag warn" }, "Past date"),
      ),
      el("span", { class: "sub" }, slotText(order.time_slot)),
    ),
    el("td", { "data-label": "Customer", class: "c-customer" },
      el("span", { class: "strong" }, order.customer.full_name),
      el("span", { class: "sub" }, order.customer.phone),
    ),
    el("td", { class: "num c-qty", "data-label": "Qty" }, order.total_quantity),
    el("td", { class: "num c-total", "data-label": "Total" }, money(order.total_amount)),
    el("td", { class: "c-pay", "data-label": "Payment" },
      paymentBadge(order, "admin"),
      latest && el("span", { class: "sub" }, "Ref ", el("span", { class: "ref-no" }, formatReference(latest.reference_no))),
    ),
    adminActions(order),
  );
}

// Queue order: payments to check first, then orders ready to confirm, then
// orders still waiting for the customer.
const QUEUE_PRIORITY = { submitted: 0, verified: 1, rejected: 2, unpaid: 3 };

function renderPending(orders) {
  orders.sort((a, b) => (QUEUE_PRIORITY[a.payment_status] - QUEUE_PRIORITY[b.payment_status]) ||
    a.delivery_date.localeCompare(b.delivery_date) ||
    a.time_slot.start_time.localeCompare(b.time_slot.start_time));
  const count = document.getElementById("pending-count");
  count.textContent = orders.length;
  count.classList.toggle("zero", orders.length === 0);
  pendingBody.replaceChildren(...(orders.length
    ? orders.map(pendingRow)
    : [emptyRow(7, emptyState("Nothing waiting", "Every order is confirmed. New orders will show up here first."))]));
}

// ---------- KPI tiles and the stock gauge ----------

function renderStock(full, empty) {
  document.getElementById("stat-full").textContent = full;
  document.getElementById("now-full").textContent = full;
  document.getElementById("now-empty").textContent = empty;

  // Level = share of the gallons (bottles) at the station that are full.
  const total = full + empty;
  const ratio = total ? full / total : 0;
  const y = GAUGE_EMPTY_Y - ratio * (GAUGE_EMPTY_Y - GAUGE_FULL_Y);
  document.getElementById("gauge-liquid").style.transform = `translateY(${y}px)`;
  document.getElementById("stock-sub").textContent = total
    ? `${Math.round(ratio * 100)}% of the ${total} gallons here are full`
    : "No gallons recorded";

  const low = full < LOW_STOCK;
  document.getElementById("stock-tile").classList.toggle("is-low", low);
  document.getElementById("stock-warning").hidden = !low;
  document.getElementById("stock-warning-text").textContent =
    full === 0 ? "Out of stock: record a refill" : `Low stock: under ${LOW_STOCK} full`;

  document.getElementById("restock-hint").textContent =
    `${empty} empty gallon${empty === 1 ? "" : "s"} available to refill`;

  // Pre-fill "Correct the counts" with the current numbers, unless the admin
  // has started typing new ones.
  if (!countsEdited) {
    setFullInput.value = full;
    setEmptyInput.value = empty;
  }
}

function renderKpis(data) {
  const byStatus = data.orders_by_status;
  const active = data.orders.filter((o) => o.status !== "cancelled").length;
  document.getElementById("stat-orders").textContent = active;

  const shortLabels = { placed: "placed", confirmed: "confirmed", out_for_delivery: "out", delivered: "delivered" };
  const parts = Object.keys(shortLabels)
    .filter((s) => byStatus[s])
    .map((s) => `${byStatus[s]} ${shortLabels[s]}`);
  if (byStatus.cancelled) parts.push(`${byStatus.cancelled} cancelled (not counted)`);
  document.getElementById("orders-sub").textContent = parts.join(" · ") || "No orders yet";

  // Small stacked bar: one colored piece per status, sized by its count.
  document.getElementById("status-bar").replaceChildren(...Object.keys(shortLabels)
    .filter((s) => byStatus[s])
    .map((s) => {
      const piece = el("span", { class: s });
      piece.style.flex = String(byStatus[s]);
      return piece;
    }));

  document.getElementById("stat-empty").textContent = data.empty_count;
  document.getElementById("stat-sales").textContent = money(data.sales_total);
  document.getElementById("sales-sub").textContent =
    `Paid by GCash · ${data.delivered_count} order${data.delivered_count === 1 ? "" : "s"} delivered this day`;

  renderAttention(data);

  renderStock(data.full_count, data.empty_count);
}

/** The strip above the tiles: payments to check and refunds to send, linking to Orders. */
function renderAttention(data) {
  setNavCount("nav-count-verify", data.payments_to_verify, "payments to check");
  const box = document.getElementById("attention");
  const items = [];
  if (data.payments_to_verify) {
    items.push(el("a", { class: "attention-item is-pay", href: "/admin-orders.html?payment=submitted" },
      icon("wallet"),
      el("span", {}, el("strong", {}, data.payments_to_verify),
        ` GCash payment${data.payments_to_verify === 1 ? "" : "s"} to check`),
      icon("arrow-right")));
  }
  if (data.refunds_needed) {
    items.push(el("a", { class: "attention-item is-refund", href: "/admin-orders.html?payment=refund_needed" },
      icon("undo"),
      el("span", {}, el("strong", {}, data.refunds_needed),
        ` refund${data.refunds_needed === 1 ? "" : "s"} to send back`),
      icon("arrow-right")));
  }
  box.hidden = !items.length;
  box.replaceChildren(...items);
}

// ---------- The day's orders, with a status filter ----------

// The filter chips are built once; later only their counts and state change
// (so keyboard focus stays on the chip that was clicked).
const filterChips = {};
document.getElementById("status-filter").replaceChildren(...FILTERS.map((f) => {
  const count = el("span", { class: "chip-count" }, "0");
  const chip = el("button", {
    type: "button", class: "chip", "aria-pressed": String(f.value === statusFilter),
    onclick: () => setFilter(f.value),
  }, f.label, count);
  filterChips[f.value] = { chip, count };
  return chip;
}));

function setFilter(value) {
  statusFilter = value;
  for (const [key, { chip }] of Object.entries(filterChips)) {
    chip.setAttribute("aria-pressed", String(key === value));
  }
  renderDayOrders();
}

/**
 * One compact row of the day summary: no buttons here. Actions happen in the
 * queue above or in the order's details (the row's number links there).
 */
function dayRow(order) {
  // Delivered and cancelled orders are "finished": shown more quietly.
  const finished = order.status === "delivered" || order.status === "cancelled";
  return el("tr", { class: finished ? "is-finished" : null },
    el("td", { class: "id c-id" }, el("a", { href: `/admin-orders.html?order=${order.id}`, "aria-label": `Open order #${order.id}` }, `#${order.id}`)),
    el("td", { "data-label": "Slot", class: "c-slot" }, slotText(order.time_slot)),
    el("td", { "data-label": "Customer", class: "c-customer" },
      el("span", { class: "strong" }, order.customer.full_name),
      order.driver && el("span", { class: "sub" }, `Driver: ${order.driver.full_name}`),
    ),
    el("td", { class: "num c-qty", "data-label": "Gallons" }, order.total_quantity),
    el("td", { "data-label": "Status", class: "c-status" },
      el("div", { class: "chips" }, statusBadge(order.status), paymentBadge(order, "admin")),
    ),
  );
}

function renderDayOrders() {
  if (!dashboard) return;
  const day = dayInput.value;
  const all = dashboard.orders;
  document.getElementById("day-heading").textContent = `Orders for ${formatDate(day)}`;
  document.getElementById("day-all-link").href = `/admin-orders.html?date_from=${day}&date_to=${day}`;

  filterChips.all.count.textContent = all.length;
  for (const f of FILTERS.slice(1)) {
    filterChips[f.value].count.textContent = all.filter((o) => o.status === f.value).length;
  }

  const list = statusFilter === "all" ? all : all.filter((o) => o.status === statusFilter);
  if (!all.length) {
    const isToday = day === todayISO();
    dayBody.replaceChildren(emptyRow(5, emptyState(
      "No orders for this day",
      isToday ? "New orders will appear here as customers place them." : "Pick another day, or jump back to today.",
      !isToday && { label: "Go to today", onclick: () => setDay(todayISO()) },
    )));
  } else if (!list.length) {
    const label = FILTERS.find((f) => f.value === statusFilter).label.toLowerCase();
    dayBody.replaceChildren(emptyRow(5, emptyState(
      `No “${label}” orders`, "Nothing with this status on this day.",
      { label: "Show all orders", onclick: () => setFilter("all") },
    )));
  } else {
    dayBody.replaceChildren(...list.map(dayRow));
  }
}

// ---------- Choosing the day ----------

function renderDayTitle() {
  const day = dayInput.value;
  const relative = relativeDay(day);
  const title = document.getElementById("day-title");
  title.replaceChildren(formatDate(day, { weekday: "long", month: "long", day: "numeric" }));
  if (relative) title.append(el("span", { class: "day-tag" }, relative));
  todayButton.disabled = day === todayISO();
}

function setDay(isoDate) {
  dayInput.value = isoDate;
  loadAll({ showSkeleton: true });
}

document.getElementById("prev-day").addEventListener("click", () => setDay(addDays(dayInput.value, -1)));
document.getElementById("next-day").addEventListener("click", () => setDay(addDays(dayInput.value, 1)));
todayButton.addEventListener("click", () => setDay(todayISO()));
dayInput.addEventListener("change", () => setDay(dayInput.value || todayISO()));

// ---------- Loading everything ----------

async function loadAll({ showSkeleton = false } = {}) {
  if (!dayInput.value) dayInput.value = todayISO();
  const day = dayInput.value;
  renderDayTitle();
  if (showSkeleton) {
    pendingBody.replaceChildren(...skeletonRows(7, 2));
    dayBody.replaceChildren(...skeletonRows(5, 4));
  }

  // If the admin clicks through days quickly, only the newest answer is used.
  const requestId = ++latestRequest;
  try {
    const [pending, data] = await Promise.all([
      api("/api/orders?status=placed"),
      api(`/api/admin/dashboard?delivery_date=${day}`),
    ]);
    if (requestId !== latestRequest) return;
    dashboard = data;
    clearMessage(message);
    renderPending(pending);
    renderKpis(data);
    renderDayOrders();
    document.getElementById("updated").textContent =
      `Updated ${new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  } catch (err) {
    if (requestId !== latestRequest) return;
    showMessage(message, `Couldn't load the dashboard: ${err.message}`);
    message.append(el("button", {
      type: "button", class: "btn btn-secondary btn-sm", onclick: () => loadAll({ showSkeleton: true }),
    }, "Try again"));
    if (showSkeleton) {
      pendingBody.replaceChildren();
      dayBody.replaceChildren();
    }
  }
}

// ---------- Stock tools ----------

restockForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const box = document.getElementById("restock-message");
  clearMessage(box);
  const quantity = Number(restockInput.value);
  const button = restockForm.querySelector("button[type=submit]");
  const ok = await act(button, "Saving…",
    () => api("/api/admin/inventory/restock", { method: "POST", json: { quantity } }),
    `Recorded ${quantity} refilled gallon${quantity === 1 ? "" : "s"}.`, box);
  if (ok) restockInput.value = "";
  await loadAll();
});

restockInput.addEventListener("input", () => clearMessage(document.getElementById("restock-message")));

[setFullInput, setEmptyInput].forEach((input) => input.addEventListener("input", () => { countsEdited = true; }));

countForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const box = document.getElementById("count-message");
  clearMessage(box);
  const full = Number(setFullInput.value);
  const empty = Number(setEmptyInput.value);
  const confirmed = await confirmDialog({
    title: "Save the new stock counts?",
    message: dashboard
      ? `Full: ${dashboard.full_count} → ${full}. Empty: ${dashboard.empty_count} → ${empty}. This replaces the current numbers.`
      : `Full: ${full}. Empty: ${empty}. This replaces the current numbers.`,
    confirmLabel: "Save counts",
  });
  if (!confirmed) return;
  const button = countForm.querySelector("button[type=submit]");
  const ok = await act(button, "Saving…",
    () => api("/api/admin/inventory", { method: "PUT", json: { full_count: full, empty_count: empty } }),
    "Stock counts updated.", box);
  if (ok) countsEdited = false;
  await loadAll();
});

refreshButton.addEventListener("click", () => withBusy(refreshButton, "Refreshing…", () => loadAll()));

loadAll({ showSkeleton: true });
// Refresh every 30 seconds, but not while the admin is typing, a dialog is
// open, a request is running, or the tab is hidden.
setInterval(() => {
  if (!document.hidden && !userIsTyping() && !dialogIsOpen() && !actionRunning) loadAll();
}, 30000);
