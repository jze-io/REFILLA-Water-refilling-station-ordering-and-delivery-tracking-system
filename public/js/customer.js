/*
 * Customer page: place an order, pay for it with GCash, and follow its status.
 *
 * Payment flow: after placing an order the customer sends the money with the
 * GCash app, then gives us the 13-digit reference number and a screenshot of
 * the receipt. The station checks it by hand and then confirms the order.
 */

const user = requireRole("customer");
setupTopbar(user);

const form = document.getElementById("order-form");
const quantityInput = document.getElementById("quantity");
const qtyMinus = document.getElementById("qty-minus");
const qtyPlus = document.getElementById("qty-plus");
const dateInput = document.getElementById("delivery-date");
const dayChips = [...document.querySelectorAll(".date-row .chip")];
const slotBox = document.getElementById("time-slots");
const addressInput = document.getElementById("address");
const notesInput = document.getElementById("notes");
const submitButton = document.getElementById("place-order");
const estimate = document.getElementById("estimate");
const orderMessage = document.getElementById("order-message");
const listMessage = document.getElementById("list-message");
const ordersBox = document.getElementById("orders");
const refreshButton = document.getElementById("refresh");

const QTY_MIN = 1;
const QTY_MAX = 50;
const PAST_PREVIEW = 4; // how many past orders to show before "Show all"
const ACTIVE_STATUSES = ["placed", "confirmed", "out_for_delivery"];
// The last address is remembered per account, on this device only.
const ADDRESS_KEY = `water.lastAddress.${user.id}`;

// The four steps of a normal order, with the timestamp the API gives for each.
// (The API has no timestamp for "out for delivery", so that step shows none.)
const STEPS = [
  { status: "placed", label: "Placed", time: (order) => order.created_at },
  { status: "confirmed", label: "Confirmed", time: (order) => order.confirmed_at },
  { status: "out_for_delivery", label: "Out for delivery", time: () => null },
  { status: "delivered", label: "Delivered", time: (order) => order.delivered_at },
];

// What the "Placed" step says while the order waits for its payment.
const PLACED_SUBLABEL = {
  unpaid: "Waiting for payment",
  submitted: "Checking payment",
  verified: "Paid",
  rejected: "Pay again",
};

let refillPrice = 0;
let slots = [];
let showAllPast = false;
let newOrderId = null; // highlights the card of an order just placed

// ---------- Greeting ----------

function greetingText() {
  const hour = new Date().getHours();
  const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return `${part}, ${user.full_name.split(" ")[0]}`;
}
document.getElementById("greeting").textContent = greetingText();

/** One short sentence about the most important active order. */
function renderGreetingStatus(active) {
  const box = document.getElementById("greeting-status");
  const count = (status) => active.filter((o) => o.status === status).length;
  const onTheWay = count("out_for_delivery");
  const confirmed = active.find((o) => o.status === "confirmed");
  const toPay = active.find((o) => o.status === "placed" && ["unpaid", "rejected"].includes(o.payment_status));
  let text;
  if (onTheWay) {
    text = onTheWay === 1 ? "Your water is on the way!" : `${onTheWay} orders are on the way!`;
  } else if (toPay) {
    // Same words as the order card: "not accepted -> Pay again", or "Pay now".
    const rejected = toPay.payment_status === "rejected";
    box.replaceChildren(
      el("span", {}, rejected
        ? `Your payment for order #${toPay.id} wasn't accepted.`
        : `Order #${toPay.id} is waiting for your GCash payment.`),
      el("button", { type: "button", class: "link-button", onclick: () => openPaymentStep(toPay) }, rejected ? "Pay again" : "Pay now"),
    );
    return;
  } else if (confirmed) {
    const day = relativeDay(confirmed.delivery_date) || formatDate(confirmed.delivery_date);
    text = `Order #${confirmed.id} is confirmed for ${day}, ${slotText(confirmed.time_slot)}.`;
  } else if (count("placed")) {
    text = "We've got your payment details. The station will check them and confirm your order soon.";
  } else {
    text = "Need water? Order a refill below. It only takes a few seconds.";
  }
  // replaceChildren() would print "false", so only add the link when needed.
  box.replaceChildren(el("span", {}, text));
  if (active.length) box.append(el("a", { href: "#orders-section" }, "Track my orders"));
}

// ---------- Order form: quantity stepper ----------

function clampQuantity(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return QTY_MIN;
  return Math.min(QTY_MAX, Math.max(QTY_MIN, n));
}

function setQuantity(value) {
  quantityInput.value = clampQuantity(value);
  updateSummary();
}

qtyMinus.addEventListener("click", () => setQuantity(Number(quantityInput.value) - 1));
qtyPlus.addEventListener("click", () => setQuantity(Number(quantityInput.value) + 1));
quantityInput.addEventListener("input", updateSummary); // live while typing
quantityInput.addEventListener("change", () => setQuantity(quantityInput.value)); // fix it when done

// ---------- Order form: date chips + date picker ----------

// No ordering for past dates.
dateInput.min = todayISO();
dateInput.value = todayISO();

/** Mark "Today" or "Tomorrow" as pressed when it matches the picked date. */
function syncDayChips() {
  for (const chip of dayChips) {
    const chipDate = addDays(todayISO(), Number(chip.dataset.days));
    chip.setAttribute("aria-pressed", String(dateInput.value === chipDate));
  }
}

for (const chip of dayChips) {
  chip.addEventListener("click", () => {
    dateInput.value = addDays(todayISO(), Number(chip.dataset.days));
    syncDayChips();
    updateSummary();
  });
}
dateInput.addEventListener("change", () => {
  syncDayChips();
  updateSummary();
});

// ---------- Order form: time slots (radio cards) ----------

function slotPeriod(slot) {
  const hour = Number(slot.start_time.slice(0, 2)); // "08:00:00" -> 8
  if (hour < 12) return "Morning";
  if (hour < 17) return "Afternoon";
  return "Evening";
}

function renderSlots() {
  if (!slots.length) {
    slotBox.replaceChildren(el("p", { class: "hint" }, "No delivery times are open right now. Please call the station."));
    return;
  }
  slotBox.replaceChildren(...slots.map((slot, i) =>
    el("label", { class: "slot-option" },
      el("input", {
        type: "radio", name: "time-slot", value: slot.id,
        checked: i === 0, required: i === 0, onchange: updateSummary,
      }),
      el("span", { class: "slot-body" },
        el("span", { class: "slot-period" }, slotPeriod(slot)),
        el("span", { class: "slot-time" }, slotText(slot)),
      ),
    ),
  ));
}

function selectedSlot() {
  const checked = slotBox.querySelector("input[name=time-slot]:checked");
  return checked ? slots.find((s) => String(s.id) === checked.value) : null;
}

// ---------- Order form: live summary ----------

function updateSummary() {
  const qty = Number(quantityInput.value) || 0;
  qtyMinus.disabled = qty <= QTY_MIN;
  qtyPlus.disabled = qty >= QTY_MAX;

  document.getElementById("sum-items").textContent = gallons(qty);
  document.getElementById("sum-price").textContent = refillPrice ? `${money(refillPrice)} per gallon` : "—";
  estimate.textContent = refillPrice && qty ? money(qty * refillPrice) : "—";

  const slot = selectedSlot();
  const day = dateInput.value;
  document.getElementById("sum-when").textContent = day
    ? `${relativeDay(day) || formatDate(day)}${slot ? `, ${slotText(slot)}` : ""}`
    : "—";
}

async function loadFormData() {
  try {
    const [slotList, pricing] = await Promise.all([api("/api/time-slots"), api("/api/pricing")]);
    slots = slotList;
    refillPrice = Number(pricing.refill_price);
    renderSlots();
  } catch (err) {
    slotBox.replaceChildren();
    showMessage(orderMessage, `Couldn't load delivery times: ${err.message}`);
  }
  updateSummary();
}

// Pre-fill the address used last time (a small convenience).
const savedAddress = localStorage.getItem(ADDRESS_KEY);
if (savedAddress) addressInput.value = savedAddress;

// ---------- Water-fill progress for one order ----------

/**
 * Draws the order's progress as water filling a pipe through the 4 steps.
 * `animate` makes the water rise from empty (used on the first load only,
 * so the 30-second refresh doesn't replay it).
 */
function waterProgress(order, animate) {
  const cancelled = order.status === "cancelled";
  // Index of the last step this order reached.
  let reached = STEPS.findIndex((s) => s.status === order.status);
  if (cancelled) reached = order.confirmed_at ? 1 : 0;
  const level = cancelled ? 0 : (reached / (STEPS.length - 1)) * 100;

  const water = el("div", { class: "flow-water" });
  water.style.setProperty("--level", animate ? "0%" : `${level}%`);
  if (animate) {
    // Two frames later the browser has drawn the empty pipe, so the change animates.
    requestAnimationFrame(() => requestAnimationFrame(() => water.style.setProperty("--level", `${level}%`)));
  }

  const steps = STEPS.map((step, i) => {
    const done = i <= reached;
    const current = !cancelled && i === reached && order.status !== "delivered";
    let className = "flow-step";
    if (done) className += " is-done";
    if (current) className += " is-current";
    if (cancelled && !done) className += " is-skipped";

    let timeText = done ? formatTime(step.time(order)) : "";
    if (current && step.status === "out_for_delivery") timeText = "On the way";
    // Payment is part of the "Placed" stage.
    if (current && step.status === "placed") timeText = PLACED_SUBLABEL[order.payment_status] || timeText;

    // Hidden words so screen readers hear the progress, not just the labels.
    const srState = current ? "Current step: " : done ? "Done: " : "Not reached: ";
    return el("li", { class: className, "aria-current": current ? "step" : null },
      el("span", { class: "flow-node", "aria-hidden": "true" }, icon("check")),
      el("span", { class: "flow-label" }, el("span", { class: "visually-hidden" }, srState), step.label),
      el("span", { class: "flow-time" }, timeText),
    );
  });

  let className = "flow";
  if (cancelled) className += " is-cancelled";
  if (order.status === "out_for_delivery") className += " is-moving";

  return el("div", { class: className },
    el("div", { class: "flow-pipe", "aria-hidden": "true" }, water),
    el("ol", { class: "flow-steps", "aria-label": "Order progress" }, steps),
    cancelled && el("p", { class: "flow-cancel" }, icon("x"), `Cancelled ${formatTime(order.cancelled_at)}`),
  );
}

// ---------- Order cards ----------

function orderCard(order, { past = false, animate = false } = {}) {
  const titleId = `order-${order.id}-title`;
  const day = relativeDay(order.delivery_date);
  const when = `${day ? `${day}, ` : ""}${formatDate(order.delivery_date)} · ${slotText(order.time_slot)}`;

  let className = "order-card";
  if (past) className += " is-past";
  if (order.id === newOrderId) className += " is-new";

  return el("article", { class: className, "aria-labelledby": titleId, "data-order-id": order.id },
    el("div", { class: "order-head" },
      el("div", { class: "order-title" },
        el("span", { class: "order-id" }, `Order #${order.id}`),
        el("h4", { class: "order-name", id: titleId }, `${gallons(order.total_quantity)} · ${money(order.total_amount)}`),
      ),
      el("div", { class: "chips" }, statusBadge(order.status), paymentBadge(order, "customer")),
    ),
    waterProgress(order, animate),
    paymentNextStep(order),
    el("div", { class: "order-meta" },
      el("div", {}, icon("calendar"), el("span", {}, when)),
      el("div", {}, icon("pin"), el("span", {}, order.delivery_address)),
      order.driver && el("div", {}, icon("truck"), el("span", {}, `Driver: ${order.driver.full_name}`)),
      !past && order.notes && el("div", {}, icon("note"), el("span", {}, order.notes)),
      order.status === "delivered" && order.empties_returned > 0 &&
        el("div", {}, icon("check"), el("span", {}, `${order.empties_returned} empty gallon${order.empties_returned === 1 ? "" : "s"} returned`)),
    ),
    order.delivery_proof && el("div", { class: "order-foot" },
      el("button", {
        type: "button",
        class: "btn btn-secondary btn-sm",
        onclick: () => showPhotoDialog({
          title: `Delivery photo · order #${order.id}`,
          path: `/api/orders/${order.id}/delivery-proof/photo`,
          altText: `Photo taken by the driver when order #${order.id} was delivered`,
          caption: `Taken by ${order.delivery_proof.uploaded_by.full_name}, ${formatTime(order.delivery_proof.created_at)}.`,
        }),
      }, icon("image"), "View delivery photo"),
    ),
    order.status === "placed" && el("div", { class: "order-foot" },
      el("button", {
        type: "button",
        class: "btn btn-ghost-danger btn-sm",
        onclick: (event) => cancelOrder(order, event.currentTarget),
      }, icon("x"), "Cancel order"),
    ),
  );
}

/** Active orders first (soonest delivery on top), then past orders. */
function renderOrders(orders, animate) {
  const bySchedule = (a, b) => a.delivery_date.localeCompare(b.delivery_date) ||
    a.time_slot.start_time.localeCompare(b.time_slot.start_time);
  const active = orders.filter((o) => ACTIVE_STATUSES.includes(o.status)).sort(bySchedule);
  const past = orders.filter((o) => !ACTIVE_STATUSES.includes(o.status)); // newest first (API order)

  renderGreetingStatus(active);

  if (!orders.length) {
    ordersBox.replaceChildren(emptyState(
      "No orders yet",
      "Your first refill is a few taps away: choose how many gallons and a time, then tap Place order.",
      { label: "Start my first order", onclick: () => quantityInput.focus() },
    ));
    return;
  }

  const groups = [
    el("section", { class: "orders-group", "aria-labelledby": "active-title" },
      el("h3", { id: "active-title" }, "Active", el("span", { class: "count-pill" }, active.length)),
      active.length
        ? active.map((o) => orderCard(o, { animate }))
        : el("p", { class: "inline-note" }, "No active orders right now. Your next refill is one tap away."),
    ),
  ];

  if (past.length) {
    const shown = showAllPast ? past : past.slice(0, PAST_PREVIEW);
    groups.push(el("section", { class: "orders-group", "aria-labelledby": "past-title" },
      el("h3", { id: "past-title" }, "Past", el("span", { class: "count-pill" }, past.length)),
      shown.map((o) => orderCard(o, { past: true })),
      past.length > PAST_PREVIEW && el("button", {
        type: "button",
        class: "btn btn-ghost btn-sm",
        "aria-expanded": String(showAllPast),
        onclick: () => { showAllPast = !showAllPast; renderOrders(orders, false); },
      }, showAllPast ? "Show fewer" : `Show all ${past.length} past orders`),
    ));
  }

  ordersBox.replaceChildren(...groups);
}

async function loadOrders({ firstLoad = false } = {}) {
  if (firstLoad) ordersBox.replaceChildren(...skeletonCards(2));
  try {
    const orders = await api("/api/orders");
    clearMessage(listMessage);
    renderOrders(orders, firstLoad);
    if (newOrderId) {
      const card = ordersBox.querySelector(`[data-order-id="${newOrderId}"]`);
      if (card) card.scrollIntoView({ block: "center", behavior: "smooth" });
      newOrderId = null;
    }
  } catch (err) {
    if (firstLoad) ordersBox.replaceChildren();
    showMessage(listMessage, `Couldn't load your orders: ${err.message}`);
    listMessage.append(el("button", {
      type: "button", class: "btn btn-secondary btn-sm", onclick: () => loadOrders({ firstLoad: true }),
    }, "Try again"));
  } finally {
    ordersBox.setAttribute("aria-busy", "false");
  }
}

async function cancelOrder(order, button) {
  const ok = await confirmDialog({
    title: `Cancel order #${order.id}?`,
    message: `${gallons(order.total_quantity)} for ${formatDate(order.delivery_date)}, ${slotText(order.time_slot)}. ` +
      (["submitted", "verified"].includes(order.payment_status)
        ? `You already sent your GCash payment, so the station will refund ${money(order.total_amount)} to your GCash.`
        : "You can place a new order anytime."),
    confirmLabel: "Cancel order",
    cancelLabel: "Keep order",
    danger: true,
  });
  if (!ok) return;
  try {
    await withBusy(button, "Cancelling…", () =>
      api(`/api/orders/${order.id}/status`, { method: "PATCH", json: { status: "cancelled" } }));
    toast(`Order #${order.id} was cancelled.`);
    await loadOrders();
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------- GCash: what to do next on each order card ----------

/** A short box under the progress telling the customer what happens next. */
function paymentNextStep(order) {
  const state = paymentState(order);
  const latest = latestPayment(order);
  const amount = money(order.total_amount);

  if (order.status === "cancelled") {
    if (state === "refund_needed") {
      return el("div", { class: "pay-note-box is-info" }, icon("undo"),
        el("p", {}, el("strong", {}, "Refund in progress. "), `The station will send ${amount} back to your GCash.`));
    }
    if (state === "refunded") {
      return el("div", { class: "pay-note-box is-ok" }, icon("check"),
        el("p", {}, el("strong", {}, "Refunded. "), `${amount} was sent back to your GCash.`));
    }
    return null;
  }
  if (order.status !== "placed") return null; // paid and on its way: nothing to do

  if (state === "unpaid") {
    return el("div", { class: "pay-note-box is-action" },
      icon("wallet"),
      el("p", {}, el("strong", {}, `Pay ${amount} with GCash `), "so the station can confirm your order."),
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => openPaymentStep(order) }, "Pay now"),
    );
  }
  if (state === "submitted") {
    return el("div", { class: "pay-note-box is-wait" }, icon("clock"),
      el("p", {}, el("strong", {}, "Payment being checked. "),
        "Ref ", el("span", { class: "ref-no" }, formatReference(latest.reference_no)),
        ". We'll confirm your order as soon as we see it."));
  }
  if (state === "rejected") {
    return el("div", { class: "pay-note-box is-problem" },
      icon("alert"),
      el("p", {}, el("strong", {}, "Your payment wasn't accepted. "),
        latest && latest.reject_reason ? `The station says: “${latest.reject_reason}”` : "Please check it and pay again."),
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => openPaymentStep(order) }, "Pay again"),
    );
  }
  if (state === "verified") {
    return el("div", { class: "pay-note-box is-ok" }, icon("check"),
      el("p", {}, el("strong", {}, "Paid. "), "The station will confirm your delivery time soon."));
  }
  return null;
}

// ---------- GCash: the payment step ----------

let paymentInfo = null; // the station's GCash account, loaded once

/**
 * Open the payment step for one order: how much to send and where, then
 * the reference number and a receipt screenshot.
 */
async function openPaymentStep(order) {
  try {
    if (!paymentInfo) paymentInfo = await api("/api/payment-info");
  } catch (err) {
    toast(`Couldn't load the GCash details: ${err.message}`, "error");
    return;
  }
  const info = paymentInfo;
  const amount = money(order.total_amount);
  const amountPlain = Number(order.total_amount).toFixed(2);
  const day = relativeDay(order.delivery_date) || formatDate(order.delivery_date);

  // --- Step 1: how to pay
  const payTo = el("div", { class: "pay-to" },
    el("div", { class: "pay-amount" },
      el("span", { class: "pay-amount-label" }, "Amount to send"),
      el("strong", { class: "pay-amount-value" }, amount),
      el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => copyText(amountPlain, "Amount") }, icon("copy"), "Copy amount"),
    ),
    el("div", { class: "pay-account" },
      el("span", { class: "gcash-mark", "aria-hidden": "true" }, "G"),
      el("div", { class: "pay-account-text" },
        el("span", { class: "pay-account-label" }, "Send to this GCash account"),
        el("strong", {}, info.gcash_name || "Refilla"),
        el("span", { class: "ref-no pay-number" }, info.gcash_number || "—"),
      ),
      info.gcash_number && el("button", {
        type: "button", class: "btn btn-secondary btn-sm",
        onclick: () => copyText(info.gcash_number.replace(/\s/g, ""), "GCash number"),
      }, icon("copy"), "Copy number"),
    ),
  );
  const qr = info.has_qr && el("details", { class: "pay-qr" },
    el("summary", {}, icon("qr"), "Show the station's QR code"),
    photoFrame("/api/payment-info/qr", "The station's GCash QR code", "qr-frame"),
  );
  const steps = el("ol", { class: "pay-steps" },
    el("li", {}, "Open GCash and tap ", el("strong", {}, "Send"), info.has_qr ? " (or scan the QR code)." : "."),
    el("li", {}, "Send exactly ", el("strong", {}, amount), ` to ${info.gcash_name || "the station"}.`),
    el("li", {}, "On the receipt, find the 13-digit ", el("strong", {}, "Ref No."), " and take a screenshot."),
    el("li", {}, "Enter the reference number and add the screenshot below."),
  );

  // --- Step 2: the proof
  const refInput = el("input", {
    id: "pay-ref", type: "text", inputmode: "numeric", autocomplete: "off", spellcheck: "false",
    maxlength: "20", placeholder: "1234 567 890123", "aria-describedby": "pay-ref-hint pay-ref-error", required: true,
  });
  const refError = el("p", { class: "field-error", id: "pay-ref-error", hidden: true });
  const fileInput = el("input", { id: "pay-receipt", type: "file", accept: "image/*", "aria-describedby": "pay-receipt-error" });
  const fileError = el("p", { class: "field-error", id: "pay-receipt-error", hidden: true });
  const pickBox = el("label", { class: "file-pick", for: "pay-receipt" },
    fileInput,
    el("span", { class: "pick-icon", "aria-hidden": "true" }, icon("upload")),
    el("span", {}, "Add the receipt screenshot", el("small", {}, "From your gallery · JPG or PNG, up to 8 MB")),
  );
  const preview = el("div", { class: "file-preview", hidden: true });
  const alertBox = el("div", { class: "form-alert", role: "alert" });
  const submit = el("button", { type: "submit", class: "btn btn-primary btn-lg btn-block" }, icon("check"), "Send payment details");
  let previewUrl = null;

  function setError(box, input, text) {
    box.hidden = !text;
    box.replaceChildren();
    if (text) box.append(icon("alert"), el("span", {}, text));
    if (input) {
      if (text) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
    }
  }
  function checkRef() {
    const digits = cleanReference(refInput.value);
    if (!digits) return "Enter the reference number from your GCash receipt.";
    if (digits.length !== 13) return `The reference number has 13 digits (you entered ${digits.length}).`;
    return "";
  }
  refInput.addEventListener("blur", () => {
    if (!refInput.value) return;
    setError(refError, refInput, checkRef());
    if (!checkRef()) refInput.value = formatReference(refInput.value); // easier to compare with the receipt
  });
  refInput.addEventListener("input", () => { if (refInput.getAttribute("aria-invalid")) setError(refError, refInput, checkRef()); });

  function showPreview(file) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    preview.replaceChildren(
      el("img", { src: previewUrl, alt: "Preview of your receipt screenshot" }),
      el("div", {}, el("div", { class: "file-name" }, file.name), el("div", { class: "file-size" }, `${Math.max(1, Math.round(file.size / 1024))} KB`)),
      el("span", { class: "spacer" }),
      el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => fileInput.click() }, "Change"),
    );
    preview.hidden = false;
    pickBox.hidden = true;
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    setError(fileError, null, "");
    pickBox.classList.remove("is-invalid");
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setError(fileError, null, "That file is not a picture. Choose the screenshot of your GCash receipt.");
      pickBox.classList.add("is-invalid");
      fileInput.value = "";
      return;
    }
    showPreview(file);
  });

  const form = el("form", { class: "pay-form", novalidate: true },
    el("h3", { class: "pay-section-title" }, el("span", { class: "step-dot" }, "2"), "Tell us about your payment"),
    el("div", { class: "field" },
      el("label", { for: "pay-ref" }, "GCash reference number"),
      el("div", { class: "input-wrap" }, el("span", { class: "lead" }, icon("note")), refInput),
      el("p", { class: "hint", id: "pay-ref-hint" }, "13 digits, shown as “Ref No.” on your GCash receipt."),
      refError,
    ),
    el("div", { class: "field" },
      el("span", { class: "label-text" }, "Receipt screenshot"),
      pickBox, preview, fileError,
    ),
    alertBox,
    submit,
    el("p", { class: "pay-fineprint" }, icon("shield"), "The station checks every payment by hand before confirming. Never send money to any other number."),
  );

  const sheet = openSheet({
    title: `Pay for order #${order.id}`,
    subtitle: `${gallons(order.total_quantity)} · ${day}, ${slotText(order.time_slot)}`,
    content: [
      el("h3", { class: "pay-section-title" }, el("span", { class: "step-dot" }, "1"), "Send the money with GCash"),
      payTo, qr, steps, form,
    ],
    onClose: () => { if (previewUrl) URL.revokeObjectURL(previewUrl); },
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertBox.className = "form-alert";
    alertBox.replaceChildren();
    const refProblem = checkRef();
    setError(refError, refInput, refProblem);
    const file = fileInput.files[0];
    setError(fileError, null, file ? "" : "Add the screenshot of your GCash receipt.");
    pickBox.classList.toggle("is-invalid", !file);
    if (refProblem) { refInput.focus(); return; }
    if (!file) { fileInput.focus(); return; }

    try {
      const updated = await withBusy(submit, "Sending…", async () => {
        const data = new FormData();
        data.append("reference_no", cleanReference(refInput.value));
        data.append("receipt", await shrinkImage(file), file.name || "receipt.jpg");
        return api(`/api/orders/${order.id}/payments`, { method: "POST", multipart: data });
      });
      // Success: thank the customer, then refresh the list behind the sheet.
      sheet.body.replaceChildren(el("div", { class: "sheet-success" },
        el("span", { class: "success-icon" }, icon("check")),
        el("h3", { tabindex: "-1", id: "pay-done" }, "Payment details sent"),
        el("p", {}, `Thank you! The station will check your GCash payment and confirm order #${updated.id}.`),
        el("p", { class: "ref-no" }, `Ref ${formatReference(refInput.value)}`),
        el("button", { type: "button", class: "btn btn-primary", onclick: () => sheet.close() }, "Done"),
      ));
      sheet.body.querySelector("#pay-done").focus();
      loadOrders();
    } catch (err) {
      const text = err.message;
      if (err.status === 409 && /reference|13 digits/i.test(text)) {
        setError(refError, refInput, text);
        refInput.focus();
      } else if (err.status === 422) {
        setError(fileError, null, text);
        pickBox.hidden = false;
        preview.hidden = true;
        pickBox.classList.add("is-invalid");
        fileInput.value = "";
        fileInput.focus();
      } else {
        alertBox.className = "form-alert is-shown";
        alertBox.replaceChildren(icon("alert"), el("span", {}, text));
        if (err.status === 409) loadOrders(); // the order changed meanwhile
      }
    }
  });
}

// ---------- Placing an order ----------

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearMessage(orderMessage);
  setQuantity(quantityInput.value);
  const slot = selectedSlot();
  if (!slot) {
    showMessage(orderMessage, "Please choose a delivery time.");
    return;
  }
  try {
    // withBusy disables the button, which also prevents double orders.
    await withBusy(submitButton, "Placing order…", async () => {
      const order = await api("/api/orders", {
        method: "POST",
        json: {
          quantity: Number(quantityInput.value),
          delivery_date: dateInput.value,
          time_slot_id: slot.id,
          delivery_address: addressInput.value,
          notes: notesInput.value || null,
        },
      });
      localStorage.setItem(ADDRESS_KEY, addressInput.value.trim());
      notesInput.value = "";
      newOrderId = order.id;
      await loadOrders();
      openPaymentStep(order); // next: pay with GCash
    });
  } catch (err) {
    showMessage(orderMessage, err.message); // shown right above the button
  }
});

refreshButton.addEventListener("click", () => withBusy(refreshButton, "Refreshing…", () => loadOrders()));

loadFormData();
loadOrders({ firstLoad: true });
// Keep statuses fresh every 30 seconds (skipped while a dialog is open or the tab is hidden).
setInterval(() => {
  if (!document.hidden && !dialogIsOpen()) loadOrders();
}, 30000);
