/*
 * admin-shared.js - helpers used by more than one admin page:
 *   - openPaymentReview(): the "Check payment" dialog (receipt, reference,
 *     amount) with Verify / Reject,
 *   - markRefunded(): record that a cancelled order's money was sent back,
 *   - activityLine(): turn one activity-log entry into a readable sentence.
 * Load after api.js and admin-layout.js.
 */

// Quick reasons the admin can tap when rejecting a payment (they can still edit the text).
const QUICK_REJECT_REASONS = [
  "No matching payment found in our GCash",
  "Wrong amount sent",
  "Screenshot is unclear, please send a clearer one",
  "Reference number doesn't match the receipt",
];

/** "₱50.00 vs ₱75.00": true when the paid amount differs from the order total. */
function amountMismatch(payment, order) {
  return Math.abs(Number(payment.amount) - Number(order.total_amount)) > 0.005;
}

/**
 * The "Check payment" dialog for the order's latest payment.
 * `onDone(updatedOrder)` runs after a successful Verify or Reject.
 */
function openPaymentReview(order, { onDone } = {}) {
  const payment = latestPayment(order);
  if (!payment) return;
  const mismatch = amountMismatch(payment, order);
  const earlier = order.payments.slice(0, -1).reverse();
  const canDecide = payment.status === "submitted";

  const details = el("div", { class: "review-details" },
    el("div", { class: "review-ref" },
      el("span", { class: "review-label" }, "GCash reference number"),
      el("strong", { class: "ref-no review-ref-value" }, formatReference(payment.reference_no)),
      el("button", {
        type: "button", class: "btn btn-ghost btn-sm",
        onclick: () => copyText(payment.reference_no, "Reference number"),
      }, icon("copy"), "Copy"),
    ),
    el("dl", { class: "review-facts" },
      el("div", { class: mismatch ? "is-mismatch" : "" },
        el("dt", {}, "Paid"),
        el("dd", {}, money(payment.amount), mismatch && el("span", { class: "mismatch-flag" }, icon("alert"), "Different from the order total")),
      ),
      el("div", {}, el("dt", {}, "Order total"), el("dd", {}, money(order.total_amount))),
      el("div", {}, el("dt", {}, "Customer"),
        el("dd", {}, order.customer.full_name, el("a", { class: "review-phone", href: `tel:${order.customer.phone.replace(/[^\d+]/g, "")}` }, order.customer.phone))),
      el("div", {}, el("dt", {}, "Order"),
        el("dd", {}, `#${order.id} · ${gallons(order.total_quantity)} · ${formatDate(order.delivery_date)}, ${slotText(order.time_slot)}`)),
      el("div", {}, el("dt", {}, "Sent"), el("dd", {}, formatTime(payment.submitted_at))),
      !canDecide && el("div", {}, el("dt", {}, "Status"), el("dd", {}, paymentBadge(order, "admin"))),
    ),
    earlier.length > 0 && el("div", { class: "review-earlier" },
      el("p", { class: "review-label" }, "Earlier attempts"),
      el("ul", {}, earlier.map((p) => el("li", {},
        el("span", { class: "ref-no" }, formatReference(p.reference_no)),
        ` · ${p.status === "rejected" ? `rejected: ${p.reject_reason || "no reason"}` : p.status}`,
      ))),
    ),
    canDecide && el("p", { class: "review-tip" }, icon("info"),
      "Open the station's GCash and look for this reference number and amount before you verify."),
  );

  const receipt = photoFrame(`/api/payments/${payment.id}/receipt`, `GCash receipt for order #${order.id}`, "review-receipt");
  const alertBox = el("div", { class: "form-alert", role: "alert" });

  // --- Footer: Verify / Reject, or the reject-reason form
  const footer = el("div", { class: "review-actions" });
  const sheet = openSheet({
    title: canDecide ? `Check payment · order #${order.id}` : `Payment · order #${order.id}`,
    subtitle: `${order.customer.full_name} · ${money(order.total_amount)}`,
    size: "lg",
    content: [el("div", { class: "review-grid" }, receipt, el("div", {}, details, alertBox))],
    footer: canDecide ? footer : null,
  });

  function showAlert(text) {
    alertBox.className = "form-alert is-shown";
    alertBox.replaceChildren(icon("alert"), el("span", {}, text));
  }

  function showDecisionButtons() {
    const rejectButton = el("button", { type: "button", class: "btn btn-ghost-danger" }, icon("x"), "Reject");
    const verifyButton = el("button", { type: "button", class: "btn btn-success" }, icon("check"), "Verify payment");
    rejectButton.addEventListener("click", showRejectForm);
    verifyButton.addEventListener("click", async () => {
      try {
        const updated = await withBusy(verifyButton, "Verifying…", () =>
          api(`/api/payments/${payment.id}/verify`, { method: "POST" }));
        toast(`Payment for order #${order.id} verified. You can confirm the order now.`);
        sheet.close();
        if (onDone) onDone(updated);
      } catch (err) {
        showAlert(err.message);
      }
    });
    footer.replaceChildren(rejectButton, verifyButton);
  }

  function showRejectForm() {
    const reason = el("textarea", {
      id: "reject-reason", rows: "2", maxlength: "300", required: true,
      "aria-describedby": "reject-hint", placeholder: "Tell the customer what went wrong",
    });
    const quick = el("div", { class: "quick-reasons", role: "group", "aria-label": "Quick reasons" },
      QUICK_REJECT_REASONS.map((text) => el("button", {
        type: "button", class: "chip chip-sm",
        onclick: () => { reason.value = text; reason.focus(); },
      }, text)));
    const back = el("button", { type: "button", class: "btn btn-secondary" }, "Back");
    const confirmReject = el("button", { type: "submit", class: "btn btn-danger" }, icon("x"), "Reject payment");
    const form = el("form", { class: "reject-form", novalidate: true },
      el("label", { for: "reject-reason" }, "Reason (the customer will see this)"),
      quick,
      reason,
      el("p", { class: "hint", id: "reject-hint" }, "3 to 300 characters. The customer can then pay again."),
      el("div", { class: "reject-buttons" }, back, confirmReject),
    );
    back.addEventListener("click", showDecisionButtons);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = reason.value.trim();
      if (text.length < 3) {
        showAlert("Write a short reason (at least 3 characters) so the customer knows what to fix.");
        reason.focus();
        return;
      }
      try {
        const updated = await withBusy(confirmReject, "Rejecting…", () =>
          api(`/api/payments/${payment.id}/reject`, { method: "POST", json: { reason: text } }));
        toast(`Payment for order #${order.id} rejected. The customer can pay again.`);
        sheet.close();
        if (onDone) onDone(updated);
      } catch (err) {
        showAlert(err.message);
      }
    });
    footer.replaceChildren(form);
    reason.focus();
  }

  if (canDecide) showDecisionButtons();
  return sheet;
}

/** Record that the GCash money of a cancelled order was sent back. */
async function markRefunded(order, button, onDone) {
  const ok = await confirmDialog({
    title: `Mark order #${order.id} as refunded?`,
    message: `Only do this after you sent ${money(order.total_amount)} back to ${order.customer.full_name}'s GCash (${order.customer.phone}).`,
    confirmLabel: "Yes, refund sent",
    cancelLabel: "Not yet",
  });
  if (!ok) return;
  try {
    const updated = await withBusy(button, "Saving…", () => api(`/api/orders/${order.id}/refund`, { method: "POST" }));
    toast(`Order #${order.id} marked as refunded.`);
    if (onDone) onDone(updated);
  } catch (err) {
    toast(err.message, "error");
  }
}

// ---------- Activity log sentences ----------

const ACTIVITY_ICONS = {
  order_placed: "drop", payment_submitted: "wallet", payment_verified: "check", payment_rejected: "x",
  status_changed: "truck", refund_marked: "undo", shift_started: "power", shift_ended: "power",
  driver_created: "user-plus", driver_deactivated: "power", driver_reactivated: "user",
  stock_restocked: "box", stock_corrected: "box",
};

const ACTIVITY_NAMES = {
  order_placed: "Order placed", payment_submitted: "Payment sent", payment_verified: "Payment verified",
  payment_rejected: "Payment rejected", status_changed: "Status changed", refund_marked: "Refund sent",
  shift_started: "Shift started", shift_ended: "Shift ended", driver_created: "Driver added",
  driver_deactivated: "Driver deactivated", driver_reactivated: "Driver reactivated",
  stock_restocked: "Stock refilled", stock_corrected: "Stock corrected",
};

/** "GCash ref 1234567890123: reason" -> { ref: "1234 567 890123", rest: "reason" } */
function splitRefNote(note) {
  const match = /GCash ref (\d{13})(?:[:,]\s*(.*))?/.exec(note || "");
  if (!match) return { ref: null, rest: note || "" };
  return { ref: formatReference(match[1]), rest: match[2] || "" };
}

/**
 * One activity entry as a readable sentence, e.g.
 * "Station Admin verified the GCash payment for order #12 · ref 1234 567 890123".
 * Returns an array of strings and elements (links to the order).
 * `linkOrders` = false inside an order's own timeline.
 */
function activityLine(entry, { linkOrders = true } = {}) {
  const who = entry.actor ? entry.actor.full_name : "The system";
  const orderRef = entry.order_id
    ? (linkOrders ? el("a", { href: `/admin-orders.html?order=${entry.order_id}` }, `order #${entry.order_id}`) : `order #${entry.order_id}`)
    : "an order";
  const { ref, rest } = splitRefNote(entry.note);
  const refPart = ref ? [" · ref ", el("span", { class: "ref-no" }, ref)] : [];

  switch (entry.action) {
    case "order_placed":
      return [`${who} placed `, orderRef];
    case "payment_submitted":
      return [`${who} sent a GCash payment for `, orderRef, ...refPart];
    case "payment_verified":
      return [`${who} verified the GCash payment for `, orderRef, ...refPart];
    case "payment_rejected":
      return [`${who} rejected the GCash payment for `, orderRef, ...refPart, rest ? `: “${rest}”` : ""];
    case "status_changed": {
      const to = STATUS_LABELS[entry.to_status] || entry.to_status;
      const verb = {
        confirmed: "confirmed", cancelled: "cancelled", out_for_delivery: "took out", delivered: "delivered",
      }[entry.to_status];
      const base = verb ? [`${who} ${verb} `, orderRef] : [`${who} moved `, orderRef, ` to ${to}`];
      return entry.note ? [...base, ` · ${entry.note}`] : base;
    }
    case "refund_marked":
      return [`${who} sent the refund for `, orderRef];
    case "shift_started":
      return [`${who} started a shift`];
    case "shift_ended":
      return entry.note ? [`${who} ended a shift · ${entry.note}`] : [`${who} ended their shift`];
    case "driver_created":
      return [`${who} added driver ${entry.note || ""}`.trim()];
    case "driver_deactivated":
      return [`${who} deactivated driver ${entry.note || ""}`.trim()];
    case "driver_reactivated":
      return [`${who} reactivated driver ${entry.note || ""}`.trim()];
    case "stock_restocked":
      return [`${who} recorded a refill · ${entry.note || ""}`];
    case "stock_corrected":
      return [`${who} corrected the stock · ${entry.note || ""}`];
    default:
      return [`${who}: ${ACTIVITY_NAMES[entry.action] || entry.action}`, entry.note ? ` · ${entry.note}` : ""];
  }
}

/** "5 min ago", "2 h ago", "3 days ago" (the exact time is shown next to it). */
function timeAgo(value) {
  const date = parseTimestamp(value);
  if (!date) return "";
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** One entry as a list item: icon, sentence, relative + exact time. */
function activityItem(entry, options) {
  return el("li", { class: `activity-item act-${entry.action}` },
    el("span", { class: "activity-icon", "aria-hidden": "true" }, icon(ACTIVITY_ICONS[entry.action] || "info")),
    el("div", { class: "activity-text" },
      el("p", {}, activityLine(entry, options)),
      el("p", { class: "activity-time" },
        el("time", { datetime: parseTimestamp(entry.created_at).toISOString() }, timeAgo(entry.created_at)),
        ` · ${formatTime(entry.created_at)}`),
    ),
  );
}
