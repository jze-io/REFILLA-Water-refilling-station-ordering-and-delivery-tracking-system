/*
 * Driver page: today's deliveries grouped by time slot (the API already
 * sorts them by slot). Drivers start a delivery, then mark it delivered and
 * record how many empty containers they collected.
 */

const user = requireRole("driver", "admin");
setupTopbar(user);

const box = document.getElementById("deliveries");
const message = document.getElementById("message");
const summary = document.getElementById("summary");

document.getElementById("heading").textContent = `Deliveries for ${formatDate(todayISO())}`;

async function changeStatus(orderId, status, empties = 0) {
  try {
    await api(`/api/orders/${orderId}/status`, {
      method: "PATCH",
      json: { status, empties_returned: empties },
    });
    message.textContent = "";
    await loadDeliveries();
  } catch (err) {
    showMessage(message, err.message);
  }
}

/** The buttons a driver sees depend on the order's status and who has it. */
function actionsFor(order) {
  if (order.status === "confirmed") {
    return el("div", { class: "actions" },
      el("button", { onclick: () => changeStatus(order.id, "out_for_delivery") }, "Start delivery"),
    );
  }

  if (order.status === "out_for_delivery") {
    const mine = order.driver && order.driver.id === user.id;
    if (!mine && user.role !== "admin") {
      // driver is empty when an admin started the delivery from the dashboard.
      const who = order.driver ? order.driver.full_name : "station staff";
      return el("div", { class: "actions muted" }, `Taken by ${who}`);
    }
    const emptiesId = `empties-${order.id}`;
    const emptiesInput = el("input", {
      id: emptiesId, type: "number", min: "0", max: "100", value: String(order.total_quantity),
    });
    return el("div", { class: "actions" },
      el("label", { for: emptiesId, style: "margin:0" }, "Empties collected"),
      emptiesInput,
      el("button", {
        class: "success",
        onclick: () => changeStatus(order.id, "delivered", Number(emptiesInput.value) || 0),
      }, "Mark delivered"),
    );
  }

  return null; // delivered: nothing left to do
}

function deliveryCard(order) {
  return el("div", { class: "card" },
    el("div", { class: "order-head" },
      el("strong", {}, `#${order.id} · ${order.customer.full_name}`),
      statusBadge(order.status),
    ),
    el("div", { class: "details" },
      el("div", {}, el("strong", {}, `${order.total_quantity} × 20L`), ` · collect ${money(order.total_amount)}`),
      el("div", {}, order.delivery_address),
      el("div", {}, "📞 ", el("a", { href: `tel:${order.customer.phone}` }, order.customer.phone)),
      order.notes && el("div", { class: "muted" }, `Note: ${order.notes}`),
      order.status === "delivered" &&
        el("div", { class: "muted" }, `${order.empties_returned} empties collected`),
    ),
    actionsFor(order),
  );
}

async function loadDeliveries() {
  try {
    const orders = await api("/api/driver/deliveries");
    const left = orders.filter((o) => o.status !== "delivered").length;
    summary.textContent = `${orders.length} deliveries · ${left} left to do`;

    if (!orders.length) {
      box.replaceChildren(el("div", { class: "card empty" }, "No confirmed deliveries for today yet."));
      return;
    }

    // Group consecutive orders under a heading for each time slot.
    const children = [];
    let currentSlot = null;
    for (const order of orders) {
      if (order.time_slot.id !== currentSlot) {
        currentSlot = order.time_slot.id;
        children.push(el("h3", { class: "slot-heading" }, order.time_slot.label));
      }
      children.push(deliveryCard(order));
    }
    box.replaceChildren(...children);
  } catch (err) {
    showMessage(message, err.message);
  }
}

document.getElementById("refresh").addEventListener("click", loadDeliveries);
loadDeliveries();
// Refresh every 30 seconds, but not while the driver is typing in a box
// (redrawing the list would wipe out what they typed).
setInterval(() => {
  if (document.activeElement?.tagName !== "INPUT") loadDeliveries();
}, 30000);
