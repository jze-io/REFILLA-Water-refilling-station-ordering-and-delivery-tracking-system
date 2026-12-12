/*
 * Driver page: today's deliveries grouped by time slot (the API already
 * sorts them by slot). Drivers start a delivery, then mark it delivered and
 * record how many empty gallons (bottles) they collected.
 *
 * Made for a phone used outdoors with one hand: big buttons, high contrast,
 * the next stop highlighted, and Call / Navigate one tap away.
 */

const user = requireRole("driver", "admin");
setupTopbar(user);
if (user.role === "admin") document.getElementById("admin-link").hidden = false;

const box = document.getElementById("deliveries");
const message = document.getElementById("message");
const summary = document.getElementById("summary");
const refreshButton = document.getElementById("refresh");
const filterButtons = [...document.querySelectorAll(".filter .chip")];

const EMPTIES_MAX = 100; // the API accepts 0 to 100

let orders = [];            // last list from the API
let filter = "todo";        // "todo", "done" or "all"
let actionRunning = false;  // pauses auto-refresh while a button's request runs
// Empties counts the driver changed but hasn't saved yet, by order id, so the
// 30-second refresh doesn't reset them.
const emptiesDraft = new Map();

document.getElementById("run-date").textContent =
  formatDate(todayISO(), { weekday: "long", month: "long", day: "numeric" });

// ---------- Helpers ----------

/** Can this user mark the order delivered? (Drivers only their own; admins any.) */
function canDeliver(order) {
  if (order.status !== "out_for_delivery") return false;
  const mine = order.driver && order.driver.id === user.id;
  return mine || user.role === "admin";
}

/**
 * The stop to highlight as "Next up": a delivery already on the road with
 * this driver comes first, then the first one waiting to start. Deliveries
 * another driver took are skipped, because this driver can't act on them.
 */
function findNextStop(list) {
  return list.find(canDeliver) || list.find((o) => o.status === "confirmed") || null;
}

function mapsUrl(address) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

/** "0917 123 4567" -> "tel:09171234567" (only digits and + are kept). */
function telUrl(phone) {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

// ---------- Empties stepper ----------

/** A [-] [n] [+] control for empties collected. Returns the row and a reader. */
function emptiesControl(order) {
  const inputId = `empties-${order.id}`;
  const hintId = `${inputId}-hint`;
  const start = emptiesDraft.has(order.id) ? emptiesDraft.get(order.id) : order.total_quantity;

  const input = el("input", {
    id: inputId, type: "number", inputmode: "numeric",
    min: "0", max: String(EMPTIES_MAX), value: String(start), "aria-describedby": hintId,
  });
  const minus = el("button", { type: "button", "aria-label": "One less empty gallon" }, icon("minus"));
  const plus = el("button", { type: "button", "aria-label": "One more empty gallon" }, icon("plus"));

  const clamp = (value) => Math.min(EMPTIES_MAX, Math.max(0, Math.round(Number(value)) || 0));
  function set(value) {
    const n = clamp(value);
    input.value = n;
    emptiesDraft.set(order.id, n);
    minus.disabled = n <= 0;
    plus.disabled = n >= EMPTIES_MAX;
  }
  minus.addEventListener("click", () => set(Number(input.value) - 1));
  plus.addEventListener("click", () => set(Number(input.value) + 1));
  input.addEventListener("input", () => emptiesDraft.set(order.id, clamp(input.value)));
  input.addEventListener("change", () => set(input.value));
  minus.disabled = start <= 0;
  plus.disabled = start >= EMPTIES_MAX;

  const row = el("div", { class: "empties-row" },
    el("label", { for: inputId }, "Empty gallons collected",
      el("small", { id: hintId }, `${order.total_quantity} ordered`)),
    el("div", { class: "stepper" }, minus, input, plus),
  );
  return { row, read: () => clamp(input.value) };
}

// ---------- Cards ----------

/** The big action at the bottom of a card depends on the status and who has it. */
function actionArea(order) {
  if (order.status === "confirmed") {
    return el("div", { class: "stop-action" },
      el("button", {
        type: "button", class: "btn btn-ink btn-xl",
        onclick: (event) => startDelivery(order, event.currentTarget),
      }, icon("truck"), "Start delivery"),
    );
  }

  if (order.status === "out_for_delivery") {
    if (!canDeliver(order)) {
      // driver is empty when an admin started the delivery from the dashboard.
      const who = order.driver ? order.driver.full_name : "station staff";
      return el("div", { class: "stop-action" }, el("p", { class: "taken" }, icon("truck"), `Taken by ${who}`));
    }
    const empties = emptiesControl(order);
    return el("div", { class: "stop-action" },
      empties.row,
      el("button", {
        type: "button", class: "btn btn-success btn-xl",
        onclick: (event) => markDelivered(order, empties.read(), event.currentTarget),
      }, icon("check"), "Mark delivered"),
    );
  }

  return null; // delivered: nothing left to do
}

function stopCard(order, isNext) {
  const titleId = `stop-${order.id}`;
  const takenByOther = order.status === "out_for_delivery" && !canDeliver(order);
  let className = "stop";
  if (isNext) className += " is-next";
  if (takenByOther) className += " is-taken";
  return el("article", { class: className, "aria-labelledby": titleId },
    isNext && el("p", { class: "next-flag" }, icon("navigate"), "Next up",
      el("span", { class: "next-flag-sub" }, "· your next stop")),
    el("div", { class: "stop-head" },
      el("div", {},
        el("p", { class: "stop-id" }, `Order #${order.id}`),
        el("h3", { class: "stop-name", id: titleId }, order.customer.full_name),
      ),
      statusBadge(order.status),
    ),
    el("div", { class: "stop-load" },
      el("span", { class: "qty" }, gallons(order.total_quantity)),
      el("span", { class: "collect" }, `Collect ${money(order.total_amount)}`),
    ),
    el("p", { class: "stop-address" }, icon("pin"), el("span", {}, order.delivery_address)),
    order.notes && el("p", { class: "stop-note" }, icon("note"), el("span", {}, order.notes)),
    el("div", { class: "stop-contact" },
      el("a", { class: "btn btn-secondary btn-xl btn-stack", href: telUrl(order.customer.phone) },
        icon("phone"), el("span", {}, "Call", el("span", { class: "sub" }, order.customer.phone))),
      el("a", {
        class: "btn btn-secondary btn-xl btn-stack", href: mapsUrl(order.delivery_address),
        target: "_blank", rel: "noopener noreferrer",
      }, icon("navigate"), el("span", {}, "Navigate", el("span", { class: "sub" }, "Google Maps"))),
    ),
    actionArea(order),
  );
}

/** Delivered orders get a small, quiet card. */
function doneCard(order) {
  const titleId = `stop-${order.id}`;
  const empties = `${order.empties_returned} empty gallon${order.empties_returned === 1 ? "" : "s"} collected`;
  return el("article", { class: "stop is-done", "aria-labelledby": titleId },
    el("div", { class: "stop-head" },
      el("div", {},
        el("p", { class: "stop-id" }, `Order #${order.id} · ${gallons(order.total_quantity)}`),
        el("h3", { class: "stop-name", id: titleId }, order.customer.full_name),
      ),
      statusBadge(order.status),
    ),
    el("p", { class: "done-line" }, icon("check"), `Delivered ${formatTime(order.delivered_at)} · ${empties}`),
  );
}

// ---------- Drawing the page ----------

function renderSummary(done, todo) {
  const total = orders.length;
  document.getElementById("done-count").textContent = done.length;
  document.getElementById("total-count").textContent = total;
  const level = total ? (done.length / total) * 100 : 0;
  document.getElementById("run-water").style.setProperty("--level", `${level}%`);
  const tube = document.getElementById("run-tube");
  tube.setAttribute("aria-valuemax", String(total));
  tube.setAttribute("aria-valuenow", String(done.length));
  tube.setAttribute("aria-valuetext", `${done.length} of ${total} delivered`);

  const onRoad = todo.filter((o) => o.status === "out_for_delivery").length;
  const toStart = todo.filter((o) => o.status === "confirmed").length;
  if (!total) summary.textContent = "No confirmed deliveries yet";
  else if (!todo.length) summary.textContent = "All done for today. Great work!";
  else summary.textContent = `${onRoad} on the road · ${toStart} to start`;

  document.getElementById("count-todo").textContent = todo.length;
  document.getElementById("count-done").textContent = done.length;
  document.getElementById("count-all").textContent = total;
}

function render() {
  const done = orders.filter((o) => o.status === "delivered");
  const todo = orders.filter((o) => o.status !== "delivered");
  renderSummary(done, todo);

  if (!orders.length) {
    box.replaceChildren(emptyState(
      "No deliveries yet today",
      "Confirmed orders for today show up here. The list also refreshes by itself every 30 seconds.",
      { label: "Check again", onclick: () => loadDeliveries() },
    ));
    return;
  }

  const visible = filter === "todo" ? todo : filter === "done" ? done : orders;
  if (!visible.length) {
    box.replaceChildren(filter === "todo"
      ? emptyState("All done for today!", `${done.length} ${done.length === 1 ? "delivery" : "deliveries"} completed.`,
        { label: "See completed", onclick: () => setFilter("done") })
      : emptyState("Nothing delivered yet", "Deliveries you complete today will be listed here.",
        { label: "Back to To do", onclick: () => setFilter("todo") }));
    return;
  }

  const next = findNextStop(orders);
  // Group consecutive orders under a heading for each time slot.
  const children = [];
  let currentSlot = null;
  for (const order of visible) {
    if (order.time_slot.id !== currentSlot) {
      currentSlot = order.time_slot.id;
      children.push(el("h2", { class: "slot-heading" }, icon("clock"), slotText(order.time_slot)));
    }
    children.push(order.status === "delivered" ? doneCard(order) : stopCard(order, order === next));
  }
  box.replaceChildren(...children);
}

function setFilter(value) {
  filter = value;
  for (const button of filterButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.filter === value));
  }
  render();
}
filterButtons.forEach((button) => button.addEventListener("click", () => setFilter(button.dataset.filter)));

async function loadDeliveries({ firstLoad = false } = {}) {
  if (firstLoad) box.replaceChildren(...skeletonCards(3));
  try {
    orders = await api("/api/driver/deliveries");
    clearMessage(message);
    render();
  } catch (err) {
    if (firstLoad) box.replaceChildren();
    showMessage(message, `Couldn't load deliveries: ${err.message}`);
    message.append(el("button", {
      type: "button", class: "btn btn-secondary btn-sm", onclick: () => loadDeliveries({ firstLoad: true }),
    }, "Try again"));
  } finally {
    box.setAttribute("aria-busy", "false");
  }
}

// ---------- Actions ----------

async function changeStatus(order, status, empties, button, busyLabel, successText) {
  actionRunning = true;
  try {
    await withBusy(button, busyLabel, () => api(`/api/orders/${order.id}/status`, {
      method: "PATCH",
      json: { status, empties_returned: empties },
    }));
    emptiesDraft.delete(order.id);
    toast(successText);
  } catch (err) {
    // E.g. another driver took it first: show why, then reload the real state.
    toast(err.message, "error");
  } finally {
    actionRunning = false;
  }
  await loadDeliveries();
}

function startDelivery(order, button) {
  return changeStatus(order, "out_for_delivery", 0, button, "Starting…",
    `On the way to ${order.customer.full_name}.`);
}

function markDelivered(order, empties, button) {
  return changeStatus(order, "delivered", empties, button, "Saving…",
    `Order #${order.id} delivered · ${empties} empty gallon${empties === 1 ? "" : "s"} collected.`);
}

refreshButton.addEventListener("click", () => withBusy(refreshButton, "", () => loadDeliveries()));

loadDeliveries({ firstLoad: true });
// Refresh every 30 seconds, but not while the driver is typing in a box
// (redrawing the list would wipe out what they typed), while a dialog is
// open, while a button's request is running, or when the tab is hidden.
setInterval(() => {
  if (!document.hidden && !userIsTyping() && !dialogIsOpen() && !actionRunning) loadDeliveries();
}, 30000);
