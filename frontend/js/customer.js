/* Customer page: place an order and follow the status of your orders. */

const user = requireRole("customer");
setupTopbar(user);

const form = document.getElementById("order-form");
const quantityInput = document.getElementById("quantity");
const dateInput = document.getElementById("delivery-date");
const slotSelect = document.getElementById("time-slot");
const estimate = document.getElementById("estimate");
const orderMessage = document.getElementById("order-message");
const listMessage = document.getElementById("list-message");
const ordersBox = document.getElementById("orders");

// The four steps of a normal order, used to draw the progress bar.
const STEPS = ["placed", "confirmed", "out_for_delivery", "delivered"];
let refillPrice = 0;

// No ordering for past dates.
dateInput.min = todayISO();
dateInput.value = todayISO();

function updateEstimate() {
  const qty = Number(quantityInput.value) || 0;
  estimate.textContent = refillPrice ? money(qty * refillPrice) : "—";
}
quantityInput.addEventListener("input", updateEstimate);

async function loadFormData() {
  const [slots, pricing] = await Promise.all([api("/api/time-slots"), api("/api/pricing")]);
  slotSelect.replaceChildren(...slots.map((s) => el("option", { value: s.id }, s.label)));
  refillPrice = Number(pricing.refill_price);
  updateEstimate();
}

function progressBar(status) {
  const reached = STEPS.indexOf(status); // -1 for cancelled
  const bar = el("div", { class: status === "cancelled" ? "steps cancelled" : "steps" });
  STEPS.forEach((_, i) => bar.append(el("span", { class: i <= reached ? "done" : "" })));
  return bar;
}

function orderCard(order) {
  const cancelButton =
    order.status === "placed" &&
    el("button", { class: "danger small", onclick: () => cancelOrder(order.id) }, "Cancel order");

  return el("div", { class: "card" },
    el("div", { class: "order-head" },
      el("strong", {}, `Order #${order.id}`),
      statusBadge(order.status),
    ),
    progressBar(order.status),
    el("div", { class: "details" },
      el("div", {}, `${formatDate(order.delivery_date)} · ${order.time_slot.label}`),
      el("div", {}, `${order.total_quantity} × 20L refill · ${money(order.total_amount)}`),
      el("div", { class: "muted" }, order.delivery_address),
      order.driver && el("div", { class: "muted" }, `Driver: ${order.driver.full_name}`),
    ),
    cancelButton && el("div", { class: "actions" }, cancelButton),
  );
}

async function loadOrders() {
  try {
    const orders = await api("/api/orders");
    listMessage.textContent = "";
    ordersBox.replaceChildren(
      ...(orders.length
        ? orders.map(orderCard)
        : [el("div", { class: "card empty" }, "No orders yet. Place your first one above.")]),
    );
  } catch (err) {
    showMessage(listMessage, err.message);
  }
}

async function cancelOrder(orderId) {
  if (!confirm(`Cancel order #${orderId}?`)) return;
  try {
    await api(`/api/orders/${orderId}/status`, { method: "PATCH", json: { status: "cancelled" } });
    await loadOrders();
  } catch (err) {
    showMessage(listMessage, err.message);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("button[type=submit]");
  button.disabled = true; // prevent double orders from double clicks
  try {
    const order = await api("/api/orders", {
      method: "POST",
      json: {
        quantity: Number(quantityInput.value),
        delivery_date: dateInput.value,
        time_slot_id: Number(slotSelect.value),
        delivery_address: document.getElementById("address").value,
        notes: document.getElementById("notes").value || null,
      },
    });
    showMessage(orderMessage, `Order #${order.id} placed! We'll confirm it soon.`, "ok");
    document.getElementById("notes").value = "";
    await loadOrders();
  } catch (err) {
    showMessage(orderMessage, err.message);
  } finally {
    button.disabled = false;
  }
});

document.getElementById("refresh").addEventListener("click", loadOrders);

loadFormData().catch((err) => showMessage(orderMessage, err.message));
loadOrders();
setInterval(loadOrders, 30000); // keep statuses fresh every 30 seconds
