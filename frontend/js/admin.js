/*
 * Admin dashboard: the day's numbers, orders waiting for confirmation (any
 * date), the day's orders, and stock management.
 */

const user = requireRole("admin");
setupTopbar(user);

const message = document.getElementById("message");
const dayInput = document.getElementById("day");
dayInput.value = todayISO();

async function run(action) {
  // Small wrapper: run an API action, show any error, then reload everything.
  message.textContent = "";
  try {
    await action();
  } catch (err) {
    showMessage(message, err.message);
  }
  await loadAll();
}

function setStatus(orderId, status) {
  return run(() =>
    api(`/api/orders/${orderId}/status`, { method: "PATCH", json: { status } }),
  );
}

/** Confirm / Cancel buttons, shown only when that move is allowed for an admin. */
function adminActions(order) {
  const buttons = [];
  if (order.status === "placed") {
    buttons.push(el("button", { class: "small success", onclick: () => setStatus(order.id, "confirmed") }, "Confirm"));
  }
  if (order.status === "placed" || order.status === "confirmed") {
    buttons.push(el("button", {
      class: "small danger",
      onclick: () => confirm(`Cancel order #${order.id}?`) && setStatus(order.id, "cancelled"),
    }, "Cancel"));
  }
  return el("td", {}, el("div", { class: "row", style: "gap:0.4rem;flex-wrap:nowrap" }, buttons));
}

function emptyRow(columns, text) {
  return el("tr", {}, el("td", { colspan: columns, class: "empty" }, text));
}

async function loadPending() {
  const orders = await api("/api/orders?status=placed");
  orders.sort((a, b) => a.delivery_date.localeCompare(b.delivery_date) ||
    a.time_slot.start_time.localeCompare(b.time_slot.start_time));
  document.getElementById("pending-count").textContent = `(${orders.length})`;
  document.getElementById("pending").replaceChildren(
    ...(orders.length
      ? orders.map((o) => el("tr", {},
          el("td", {}, o.id),
          el("td", {}, `${formatDate(o.delivery_date)} · ${o.time_slot.label}`),
          el("td", {}, o.customer.full_name),
          el("td", { class: "num" }, o.total_quantity),
          el("td", { class: "num" }, money(o.total_amount)),
          adminActions(o),
        ))
      : [emptyRow(6, "Nothing waiting. 🎉")]),
  );
}

async function loadDashboard() {
  const day = dayInput.value;
  const data = await api(`/api/admin/dashboard?delivery_date=${day}`);

  const active = data.orders.filter((o) => o.status !== "cancelled").length;
  document.getElementById("stat-orders").textContent = active;
  document.getElementById("stat-full").textContent = data.full_count;
  document.getElementById("stat-empty").textContent = data.empty_count;
  document.getElementById("stat-sales").textContent = money(data.sales_total);
  document.getElementById("day-heading").textContent = `Orders for ${formatDate(day)}`;

  // Pre-fill the "correct the counts" form with the current numbers.
  document.getElementById("set-full").value = data.full_count;
  document.getElementById("set-empty").value = data.empty_count;

  document.getElementById("day-orders").replaceChildren(
    ...(data.orders.length
      ? data.orders.map((o) => el("tr", {},
          el("td", {}, o.id),
          el("td", {}, o.time_slot.label),
          el("td", {}, o.customer.full_name, el("div", { class: "muted" }, o.customer.phone)),
          el("td", {}, o.delivery_address),
          el("td", { class: "num" }, o.total_quantity),
          el("td", { class: "num" }, money(o.total_amount)),
          el("td", {}, statusBadge(o.status), o.driver && el("div", { class: "muted" }, o.driver.full_name)),
          adminActions(o),
        ))
      : [emptyRow(8, "No orders for this day.")]),
  );
}

async function loadAll() {
  try {
    await Promise.all([loadPending(), loadDashboard()]);
  } catch (err) {
    showMessage(message, err.message);
  }
}

document.getElementById("restock-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const quantity = Number(document.getElementById("restock-qty").value);
  run(async () => {
    await api("/api/admin/inventory/restock", { method: "POST", json: { quantity } });
    document.getElementById("restock-qty").value = "";
    showMessage(message, `Recorded ${quantity} refilled containers.`, "ok");
  });
});

document.getElementById("count-form").addEventListener("submit", (event) => {
  event.preventDefault();
  run(() => api("/api/admin/inventory", {
    method: "PUT",
    json: {
      full_count: Number(document.getElementById("set-full").value),
      empty_count: Number(document.getElementById("set-empty").value),
    },
  }));
});

dayInput.addEventListener("change", loadAll);
document.getElementById("refresh").addEventListener("click", loadAll);
loadAll();
setInterval(() => {
  if (document.activeElement?.tagName !== "INPUT") loadAll();
}, 30000);
