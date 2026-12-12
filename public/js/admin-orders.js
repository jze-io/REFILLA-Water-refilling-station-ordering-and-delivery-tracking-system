/*
 * Admin "Orders" page: all order records with search, filters, pages,
 * CSV export, and a detail view for one order (payments with receipts,
 * delivery photo, timeline and the actions allowed right now).
 *
 * The filters live in the address bar (?q=&status=&payment=&page=&order=),
 * so links like admin-orders.html?payment=submitted open the right list and
 * admin-orders.html?order=12 opens that order's details.
 */

const user = requireRole("admin");
setupTopbar(user);

const PAGE_SIZE = 25;
const filtersForm = document.getElementById("filters");
const fields = {
  q: document.getElementById("f-q"),
  date_from: document.getElementById("f-from"),
  date_to: document.getElementById("f-to"),
  status: document.getElementById("f-status"),
  payment: document.getElementById("f-payment"),
};
const recordsBody = document.getElementById("records");
const message = document.getElementById("message");
const prevButton = document.getElementById("prev-page");
const nextButton = document.getElementById("next-page");
const exportButton = document.getElementById("export");

let page = 1;
let total = 0;
let latestRequest = 0;
let detailSheet = null; // the open order detail, if any

// ---------- Filters <-> address bar ----------

/** The current filters as URL parameters (only the ones that are set). */
function filterParams() {
  const params = new URLSearchParams();
  for (const [name, input] of Object.entries(fields)) {
    const value = input.value.trim();
    if (value) params.set(name, value);
  }
  return params;
}

/** Put the filters (and page / open order) into the address bar without reloading. */
function syncUrl(orderId = null) {
  const params = filterParams();
  if (page > 1) params.set("page", String(page));
  if (orderId) params.set("order", String(orderId));
  const query = params.toString();
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
}

/** Read the filters from the address bar (on first load). */
function readUrl() {
  const params = new URLSearchParams(location.search);
  for (const [name, input] of Object.entries(fields)) {
    const value = params.get(name);
    if (value === null) continue;
    // Only accept values the select boxes really offer.
    if (input.tagName === "SELECT" && ![...input.options].some((o) => o.value === value)) continue;
    input.value = value;
  }
  page = Math.max(1, Number(params.get("page")) || 1);
  return Number(params.get("order")) || null;
}

// ---------- The table ----------

function emptyRow(content) {
  return el("tr", {}, el("td", { colspan: 10, class: "empty-cell" }, content));
}

function recordRow(order) {
  const relative = relativeDay(order.delivery_date);
  const open = () => openOrderDetail(order.id);
  const row = el("tr", { class: "is-clickable" },
    el("td", { class: "id c-id" }, `#${order.id}`),
    el("td", { class: "c-placed", "data-label": "Placed" }, el("span", { class: "sub" }, formatTime(order.created_at))),
    el("td", { class: "c-when", "data-label": "Delivery" },
      el("span", { class: "strong" }, formatDate(order.delivery_date)),
      relative && el("span", { class: "day-tag" }, relative),
      el("span", { class: "sub" }, slotText(order.time_slot)),
    ),
    el("td", { class: "c-customer", "data-label": "Customer" },
      el("span", { class: "strong" }, order.customer.full_name),
      el("span", { class: "sub" }, order.customer.phone),
    ),
    el("td", { class: "num c-qty", "data-label": "Gallons" }, order.total_quantity),
    el("td", { class: "num c-total", "data-label": "Total" }, money(order.total_amount)),
    el("td", { class: "c-status", "data-label": "Status" }, statusBadge(order.status)),
    el("td", { class: "c-pay", "data-label": "Payment" }, paymentBadge(order, "admin")),
    el("td", { class: "c-driver", "data-label": "Driver" },
      order.driver ? el("span", {}, order.driver.full_name) : el("span", { class: "sub" }, "—")),
    el("td", { class: "actions-cell c-actions" },
      el("button", {
        type: "button", class: "btn btn-secondary btn-sm", "aria-label": `View order #${order.id}`,
        onclick: (event) => { event.stopPropagation(); open(); },
      }, "View")),
  );
  // A click anywhere on the row opens it too (the View button is the keyboard way).
  row.addEventListener("click", (event) => {
    if (event.target.closest("a, button")) return;
    open();
  });
  return row;
}

function skeletonRows(count) {
  return Array.from({ length: count }, () => el("tr", { "aria-hidden": "true" },
    Array.from({ length: 10 }, () => el("td", {}, el("span", { class: "skeleton skeleton-line" })))));
}

function renderPager() {
  const from = total ? (page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(page * PAGE_SIZE, total);
  document.getElementById("page-info").textContent = total ? `${from}–${to} of ${total}` : "No results";
  prevButton.disabled = page <= 1;
  nextButton.disabled = to >= total;
}

async function loadRecords({ skeleton = false } = {}) {
  const params = filterParams();
  params.set("limit", String(PAGE_SIZE));
  params.set("offset", String((page - 1) * PAGE_SIZE));
  if (skeleton) recordsBody.replaceChildren(...skeletonRows(5));
  const requestId = ++latestRequest;
  try {
    const result = await api(`/api/admin/orders?${params}`);
    if (requestId !== latestRequest) return; // a newer search started meanwhile
    total = result.total;
    // Asked for a page past the end (e.g. after filtering): go back to page 1.
    if (!result.items.length && total && page > 1) {
      page = 1;
      syncUrl();
      return loadRecords();
    }
    clearMessage(message);
    const filtered = [...filterParams().keys()].length > 0;
    document.getElementById("result-count").textContent =
      `${total} order${total === 1 ? "" : "s"}${filtered ? " match your filters" : " in total"}`;
    recordsBody.replaceChildren(...(result.items.length
      ? result.items.map(recordRow)
      : [emptyRow(emptyState(
        "No orders found",
        filtered ? "Try a different search or clear the filters." : "Orders will appear here once customers place them.",
        filtered && { label: "Clear filters", onclick: clearFilters },
      ))]));
    renderPager();
  } catch (err) {
    if (requestId !== latestRequest) return;
    showMessage(message, `Couldn't load the orders: ${err.message}`);
    recordsBody.replaceChildren();
  }
}

function applyFilters() {
  page = 1;
  syncUrl();
  loadRecords({ skeleton: true });
}

function clearFilters() {
  for (const input of Object.values(fields)) input.value = "";
  applyFilters();
  fields.q.focus();
}

filtersForm.addEventListener("submit", (event) => {
  event.preventDefault();
  applyFilters();
});
// Dates and dropdowns apply right away; the search box on Enter or after a short pause.
[fields.date_from, fields.date_to, fields.status, fields.payment].forEach((input) => input.addEventListener("change", applyFilters));
let searchTimer = null;
fields.q.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, 450);
});
document.getElementById("clear-filters").addEventListener("click", clearFilters);

prevButton.addEventListener("click", () => { page -= 1; syncUrl(); loadRecords({ skeleton: true }); });
nextButton.addEventListener("click", () => { page += 1; syncUrl(); loadRecords({ skeleton: true }); });

exportButton.addEventListener("click", () => withBusy(exportButton, "Preparing…", async () => {
  try {
    await downloadWithAuth(`/api/admin/orders.csv?${filterParams()}`, `orders-${todayISO()}.csv`);
    toast("CSV downloaded (with the current filters).");
  } catch (err) {
    toast(`Couldn't export: ${err.message}`, "error");
  }
}));

// ---------- One order's details ----------

/** Run an action from the detail view, then refresh the detail and the list. */
async function detailAction(orderId, button, busyLabel, request, successText) {
  try {
    await withBusy(button, busyLabel, request);
    toast(successText);
  } catch (err) {
    toast(err.message, "error");
  }
  refreshAfterChange(orderId);
}

function refreshAfterChange(orderId) {
  loadRecords();
  if (detailSheet && detailSheet.isOpen()) {
    detailSheet.close();
    openOrderDetail(orderId);
  }
}

function setStatus(orderId, status) {
  return api(`/api/orders/${orderId}/status`, { method: "PATCH", json: { status } });
}

/** The buttons allowed for this order right now. */
function detailActions(order) {
  const buttons = [];
  const latest = latestPayment(order);
  if (order.status === "placed" && latest && latest.status === "submitted") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-warn",
      onclick: () => openPaymentReview(order, { onDone: () => refreshAfterChange(order.id) }),
    }, icon("wallet"), "Check payment"));
  }
  if (order.status === "placed" && order.payment_status === "verified") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-primary",
      onclick: (event) => detailAction(order.id, event.currentTarget, "Confirming…",
        () => setStatus(order.id, "confirmed"), `Order #${order.id} confirmed.`),
    }, icon("check"), "Confirm order"));
  }
  if (order.refund_status === "needed") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-secondary",
      onclick: (event) => markRefunded(order, event.currentTarget, () => refreshAfterChange(order.id)),
    }, icon("undo"), "Mark refunded"));
  }
  if (order.status === "placed" || order.status === "confirmed") {
    buttons.push(el("button", {
      type: "button", class: "btn btn-ghost-danger",
      onclick: async (event) => {
        const button = event.currentTarget;
        const paid = ["submitted", "verified"].includes(order.payment_status);
        const ok = await confirmDialog({
          title: `Cancel order #${order.id}?`,
          message: `${order.customer.full_name}: ${gallons(order.total_quantity)} for ${formatDate(order.delivery_date)}.` +
            (paid ? " The customer already paid by GCash, so it will be marked “refund needed”." : ""),
          confirmLabel: "Cancel order",
          cancelLabel: "Keep order",
          danger: true,
        });
        if (ok) detailAction(order.id, button, "Cancelling…", () => setStatus(order.id, "cancelled"), `Order #${order.id} was cancelled.`);
      },
    }, "Cancel order"));
  }
  return buttons;
}

/** One payment attempt with its receipt thumbnail. */
function paymentBlock(order, payment, isLatest) {
  const thumb = photoFrame(`/api/payments/${payment.id}/receipt`, `GCash receipt, reference ${formatReference(payment.reference_no)}`, "photo-thumb");
  const openReceipt = el("button", {
    type: "button", class: "thumb-button", "aria-label": `Open the receipt for reference ${formatReference(payment.reference_no)}`,
    onclick: () => (isLatest && payment.status === "submitted"
      ? openPaymentReview(order, { onDone: () => refreshAfterChange(order.id) })
      : showPhotoDialog({
        title: `GCash receipt · order #${order.id}`,
        path: `/api/payments/${payment.id}/receipt`,
        altText: `GCash receipt for order #${order.id}`,
        caption: `Ref ${formatReference(payment.reference_no)} · ${money(payment.amount)} · sent ${formatTime(payment.submitted_at)}`,
      })),
  }, thumb);
  const label = { submitted: "To check", verified: "Verified", rejected: "Rejected" }[payment.status] || payment.status;
  return el("li", { class: `payment-block is-${payment.status}` },
    openReceipt,
    el("div", { class: "payment-info" },
      el("p", { class: "payment-top" },
        el("span", { class: `pay-chip pay-${payment.status}` }, label),
        el("strong", {}, money(payment.amount)),
        amountMismatch(payment, order) && el("span", { class: "mismatch-flag" }, icon("alert"), "Not the order total"),
      ),
      el("p", {}, "Ref ", el("span", { class: "ref-no" }, formatReference(payment.reference_no))),
      el("p", { class: "sub" }, `Sent ${formatTime(payment.submitted_at)}`,
        payment.reviewed_at ? ` · reviewed ${formatTime(payment.reviewed_at)}` : ""),
      payment.reject_reason && el("p", { class: "reject-reason" }, `Reason: “${payment.reject_reason}”`),
    ),
  );
}

async function openOrderDetail(orderId) {
  if (detailSheet && detailSheet.isOpen()) detailSheet.close();
  const loading = el("div", { class: "detail-loading" }, el("span", { class: "spinner", "aria-hidden": "true" }), "Loading order…");
  detailSheet = openSheet({ title: `Order #${orderId}`, size: "xl", content: [loading], onClose: () => syncUrl() });
  const sheet = detailSheet;
  syncUrl(orderId);

  let order;
  let timeline;
  try {
    [order, timeline] = await Promise.all([
      api(`/api/orders/${orderId}`),
      api(`/api/admin/activity?order_id=${orderId}&limit=100`),
    ]);
  } catch (err) {
    sheet.body.replaceChildren(el("div", { class: "message error" }, `Couldn't load order #${orderId}: ${err.message}`));
    return;
  }
  if (!sheet.isOpen()) return;

  const slot = `${formatDate(order.delivery_date, { weekday: "long", month: "long", day: "numeric" })}, ${slotText(order.time_slot)}`;
  const summary = el("section", { class: "detail-card", "aria-labelledby": "d-summary" },
    el("h3", { id: "d-summary" }, "Summary"),
    el("dl", { class: "detail-facts" },
      el("div", {}, el("dt", {}, "Status"), el("dd", {}, el("span", { class: "chips" }, statusBadge(order.status), paymentBadge(order, "admin")))),
      el("div", {}, el("dt", {}, "Delivery"), el("dd", {}, slot)),
      el("div", {}, el("dt", {}, "Gallons"), el("dd", {}, `${gallons(order.total_quantity)} · ${money(order.total_amount)}`)),
      el("div", {}, el("dt", {}, "Address"), el("dd", {}, order.delivery_address)),
      order.notes && el("div", {}, el("dt", {}, "Notes"), el("dd", {}, order.notes)),
      el("div", {}, el("dt", {}, "Placed"), el("dd", {}, formatTime(order.created_at))),
      order.driver && el("div", {}, el("dt", {}, "Driver"), el("dd", {}, order.driver.full_name)),
      order.status === "delivered" && el("div", {}, el("dt", {}, "Empties"), el("dd", {}, gallons(order.empties_returned))),
    ),
  );
  const customer = el("section", { class: "detail-card", "aria-labelledby": "d-customer" },
    el("h3", { id: "d-customer" }, "Customer"),
    el("p", { class: "detail-name" }, order.customer.full_name),
    el("a", { class: "btn btn-secondary btn-sm", href: `tel:${order.customer.phone.replace(/[^\d+]/g, "")}` }, icon("phone"), order.customer.phone),
  );
  const payments = el("section", { class: "detail-card", "aria-labelledby": "d-payments" },
    el("h3", { id: "d-payments" }, "GCash payments"),
    order.payments.length
      ? el("ul", { class: "payment-list" }, order.payments.slice().reverse().map((p, i) => paymentBlock(order, p, i === 0)))
      : el("p", { class: "muted" }, "No payment yet. The customer has to pay before the order can be confirmed."),
    order.refund_status !== "none" && el("p", { class: `refund-line is-${order.refund_status}` }, icon("undo"),
      order.refund_status === "needed" ? `Refund needed: send ${money(order.total_amount)} back to ${order.customer.phone}.` : "Refund sent."),
  );
  const proof = order.delivery_proof && el("section", { class: "detail-card", "aria-labelledby": "d-proof" },
    el("h3", { id: "d-proof" }, "Proof of delivery"),
    el("button", {
      type: "button", class: "thumb-button is-wide", "aria-label": "Open the delivery photo",
      onclick: () => showPhotoDialog({
        title: `Delivery photo · order #${order.id}`,
        path: `/api/orders/${order.id}/delivery-proof/photo`,
        altText: `Delivery photo for order #${order.id}`,
        caption: `Taken by ${order.delivery_proof.uploaded_by.full_name}, ${formatTime(order.delivery_proof.created_at)}`,
      }),
    }, photoFrame(`/api/orders/${order.id}/delivery-proof/photo`, `Delivery photo for order #${order.id}`, "proof-photo")),
    el("p", { class: "sub" }, `Taken by ${order.delivery_proof.uploaded_by.full_name} · ${formatTime(order.delivery_proof.created_at)}`),
  );
  const timelineCard = el("section", { class: "detail-card", "aria-labelledby": "d-timeline" },
    el("h3", { id: "d-timeline" }, "Timeline"),
    timeline.items.length
      ? el("ol", { class: "activity-list is-compact" }, timeline.items.map((entry) => activityItem(entry, { linkOrders: false })))
      : el("p", { class: "muted" }, "No recorded activity."),
  );

  const actions = detailActions(order);
  sheet.setTitle(`Order #${order.id} · ${order.customer.full_name}`);
  const parts = [];
  if (actions.length) parts.push(el("div", { class: "detail-actions" }, actions));
  parts.push(el("div", { class: "detail-grid" },
      el("div", { class: "detail-col" }, summary, customer, payments),
      el("div", { class: "detail-col" }, proof, timelineCard),
  ));
  sheet.body.replaceChildren(...parts); // (replaceChildren would print "false" for a missing part)
}

// ---------- Start ----------

const startOrder = readUrl();
loadRecords({ skeleton: true });
if (startOrder) openOrderDetail(startOrder);
