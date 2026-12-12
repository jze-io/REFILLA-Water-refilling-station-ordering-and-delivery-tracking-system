/*
 * Driver page: today's deliveries grouped by time slot (the API already
 * sorts them by slot). Drivers start their shift, start a delivery, then
 * mark it delivered with a proof photo and the number of empty gallons
 * (bottles) they collected. Every order here is already paid by GCash.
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
let onDuty = Boolean(user.is_on_duty); // admins don't use shifts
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
    const blocked = user.role === "driver" && !onDuty;
    const hintId = `start-hint-${order.id}`;
    return el("div", { class: "stop-action" },
      el("button", {
        type: "button", class: "btn btn-ink btn-xl", disabled: blocked,
        "aria-describedby": blocked ? hintId : null,
        onclick: (event) => startDelivery(order, event.currentTarget),
      }, icon("truck"), "Start delivery"),
      blocked && el("p", { class: "start-hint", id: hintId }, icon("power"), "Start your shift first (button at the top)."),
    );
  }

  if (order.status === "out_for_delivery") {
    if (!canDeliver(order)) {
      // driver is empty when an admin started the delivery from the dashboard.
      const who = order.driver ? order.driver.full_name : "station staff";
      return el("div", { class: "stop-action" }, el("p", { class: "taken" }, icon("truck"), `Taken by ${who}`));
    }
    return el("div", { class: "stop-action" },
      el("button", {
        type: "button", class: "btn btn-success btn-xl",
        onclick: () => openProofStep(order),
      }, icon("camera"), "Mark delivered"),
      el("p", { class: "start-hint quiet" }, icon("info"), "You'll take a photo of the gallons at the door."),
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
      el("span", { class: "paid-tag" }, icon("check"), `${money(order.total_amount)} paid by GCash`),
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
    order.delivery_proof && el("p", { class: "done-photo" },
      icon("camera"), "Photo taken ✓",
      el("button", {
        type: "button", class: "link-button",
        onclick: () => showPhotoDialog({
          title: `Delivery photo · order #${order.id}`,
          path: `/api/orders/${order.id}/delivery-proof/photo`,
          altText: `Proof-of-delivery photo for order #${order.id}`,
          caption: `${order.customer.full_name} · ${formatTime(order.delivery_proof.created_at)}`,
        }),
      }, "View"),
    ),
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

async function startDelivery(order, button) {
  actionRunning = true;
  try {
    await withBusy(button, "Starting…", () => api(`/api/orders/${order.id}/status`, {
      method: "PATCH",
      json: { status: "out_for_delivery" },
    }));
    toast(`On the way to ${order.customer.full_name}.`);
  } catch (err) {
    // E.g. another driver took it first, or the shift ended: show why, then reload.
    toast(err.message, "error");
    if (err.status === 409 && user.role === "driver") syncShift();
  } finally {
    actionRunning = false;
  }
  await loadDeliveries();
}

// ---------- Shift: on duty / off duty ----------

const shiftCard = document.getElementById("shift-card");
const shiftButton = document.getElementById("shift-button");
let shiftStartedAt = null; // from GET /api/driver/shift

/** Keep the saved user's duty state in step, so other pages see the same thing. */
function storeDuty(isOnDuty) {
  const saved = Session.user;
  if (!saved) return;
  saved.is_on_duty = isOnDuty;
  localStorage.setItem("user", JSON.stringify(saved));
}

function renderShift() {
  shiftCard.classList.toggle("is-on", onDuty);
  document.getElementById("shift-title").textContent = onDuty ? "On duty" : "Off duty";
  document.getElementById("shift-sub").textContent = onDuty
    ? (shiftStartedAt ? `Since ${formatTime(shiftStartedAt)}. You can take out deliveries.` : "You can take out deliveries.")
    : "Start your shift to take out deliveries.";
  shiftButton.className = `btn btn-xl ${onDuty ? "btn-secondary" : "btn-success"}`;
  shiftButton.replaceChildren(icon("power"), onDuty ? "End shift" : "Start shift");
}

/** Ask the server for the real shift (it may have changed on another device or by the admin). */
async function syncShift() {
  try {
    const shift = await api("/api/driver/shift");
    onDuty = Boolean(shift.is_on_duty);
    shiftStartedAt = shift.started_at;
    storeDuty(onDuty);
    renderShift();
    render();
  } catch { /* keep the last known state */ }
}

shiftButton.addEventListener("click", async () => {
  if (onDuty) {
    const ok = await confirmDialog({
      title: "End your shift?",
      message: "You won't be able to take out deliveries until you start a new shift. " +
        "Finish the deliveries you have on the road first.",
      confirmLabel: "End shift",
      cancelLabel: "Keep working",
    });
    if (!ok) return;
  }
  actionRunning = true;
  try {
    const fresh = await withBusy(shiftButton, onDuty ? "Ending…" : "Starting…",
      () => api(`/api/driver/shift/${onDuty ? "end" : "start"}`, { method: "POST" }));
    onDuty = Boolean(fresh.is_on_duty);
    toast(onDuty ? "Shift started. Drive safe!" : "Shift ended. Thanks for today!");
  } catch (err) {
    toast(err.message, "error"); // e.g. "deliveries still on the road"
  } finally {
    actionRunning = false;
  }
  await syncShift(); // gets the start time from the server
});

if (user.role === "driver") {
  shiftCard.hidden = false;
  renderShift();
  syncShift();
}

// ---------- Proof of delivery: photo + empties ----------

/**
 * "Mark delivered" opens this step: take a photo of the gallons at the door
 * (the phone's camera opens), check it, set the empties, then confirm.
 */
function openProofStep(order) {
  const fileInput = el("input", {
    id: "proof-photo", type: "file", accept: "image/*", capture: "environment",
    "aria-describedby": "proof-photo-error",
  });
  const photoError = el("p", { class: "field-error", id: "proof-photo-error", hidden: true });
  const pickBox = el("label", { class: "file-pick is-camera", for: "proof-photo" },
    fileInput,
    el("span", { class: "pick-icon", "aria-hidden": "true" }, icon("camera")),
    el("span", {}, "Take photo", el("small", {}, "Show the gallons at the customer's door")),
  );
  const preview = el("div", { class: "file-preview is-big", hidden: true });
  const empties = emptiesControl(order);
  const alertBox = el("div", { class: "form-alert", role: "alert" });
  const confirmButton = el("button", { type: "submit", class: "btn btn-success btn-xl btn-block" }, icon("check"), "Confirm delivery");
  let previewUrl = null;

  function setPhotoError(text) {
    photoError.hidden = !text;
    photoError.replaceChildren();
    if (text) photoError.append(icon("alert"), el("span", {}, text));
    pickBox.classList.toggle("is-invalid", Boolean(text));
  }
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    setPhotoError("");
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setPhotoError("That file is not a photo. Please take a picture with the camera.");
      fileInput.value = "";
      return;
    }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(file);
    preview.replaceChildren(
      el("img", { src: previewUrl, alt: `Your proof photo for order #${order.id}` }),
      el("div", { class: "file-row" },
        el("span", { class: "photo-ok" }, icon("check"), "Photo ready"),
        el("span", { class: "spacer" }),
        el("button", { type: "button", class: "btn btn-secondary", onclick: () => fileInput.click() }, icon("camera"), "Retake"),
      ),
    );
    preview.hidden = false;
    pickBox.hidden = true;
  });

  const form = el("form", { class: "proof-form", novalidate: true },
    el("p", { class: "proof-for" }, icon("pin"), el("span", {}, el("strong", {}, order.customer.full_name), ` · ${order.delivery_address}`)),
    el("h3", { class: "pay-section-title" }, el("span", { class: "step-dot" }, "1"), "Photo of the delivery"),
    pickBox, preview, photoError,
    el("h3", { class: "pay-section-title proof-gap" }, el("span", { class: "step-dot" }, "2"), "Empty gallons"),
    empties.row,
    alertBox,
    confirmButton,
  );

  const sheet = openSheet({
    title: `Deliver order #${order.id}`,
    subtitle: `${gallons(order.total_quantity)} · paid by GCash`,
    content: [form],
    onClose: () => { if (previewUrl) URL.revokeObjectURL(previewUrl); },
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertBox.className = "form-alert";
    alertBox.replaceChildren();
    const file = fileInput.files[0];
    if (!file) {
      setPhotoError("Take a photo first. It's the proof that the water arrived.");
      fileInput.focus();
      return;
    }
    const emptiesCount = empties.read();
    actionRunning = true;
    try {
      await withBusy(confirmButton, "Uploading…", async () => {
        const data = new FormData();
        data.append("photo", await shrinkImage(file), "delivery.jpg");
        data.append("empties_returned", String(emptiesCount));
        return api(`/api/orders/${order.id}/deliver`, { method: "POST", multipart: data });
      });
      emptiesDraft.delete(order.id);
      sheet.close();
      toast(`Order #${order.id} delivered · ${emptiesCount} empty gallon${emptiesCount === 1 ? "" : "s"} collected.`);
      await loadDeliveries();
    } catch (err) {
      if (err.status === 422) {
        setPhotoError(err.message); // e.g. "That file is not a photo"
        preview.hidden = true;
        pickBox.hidden = false;
        fileInput.value = "";
      } else {
        alertBox.className = "form-alert is-shown";
        alertBox.replaceChildren(icon("alert"), el("span", {}, err.message));
      }
    } finally {
      actionRunning = false;
    }
  });
}

refreshButton.addEventListener("click", () => withBusy(refreshButton, "", () => loadDeliveries()));

loadDeliveries({ firstLoad: true });
// Refresh every 30 seconds, but not while the driver is typing in a box
// (redrawing the list would wipe out what they typed), while a dialog is
// open, while a button's request is running, or when the tab is hidden.
setInterval(() => {
  if (!document.hidden && !userIsTyping() && !dialogIsOpen() && !actionRunning) loadDeliveries();
}, 30000);
