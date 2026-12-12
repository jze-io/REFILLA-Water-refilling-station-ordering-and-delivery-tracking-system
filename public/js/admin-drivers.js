/*
 * Admin "Drivers" page: who is on duty, each driver's deliveries today,
 * ending a shift, deactivating / reactivating accounts, shift history,
 * and adding a new driver account.
 */

const user = requireRole("admin");
setupTopbar(user);

const listBox = document.getElementById("drivers");
const message = document.getElementById("message");
const refreshButton = document.getElementById("refresh");
let drivers = [];
const openHistories = new Set(); // driver ids whose shift history is expanded

// ---------- Small helpers ----------

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

function telUrl(phone) {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

/** "2 h 15 min" between two timestamps (or until now). */
function duration(start, end) {
  const ms = (parseTimestamp(end) || new Date()) - parseTimestamp(start);
  const minutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
}

// ---------- Cards ----------

function driverCard(driver) {
  const historyId = `shifts-${driver.id}`;
  const historyBox = el("div", { class: "shift-history", id: historyId, hidden: !openHistories.has(driver.id) });
  const historyButton = el("button", {
    type: "button", class: "btn btn-ghost btn-sm", "aria-expanded": String(openHistories.has(driver.id)), "aria-controls": historyId,
  }, icon("clock"), "Shift history");
  historyButton.addEventListener("click", () => toggleHistory(driver, historyButton, historyBox));
  if (openHistories.has(driver.id)) loadHistory(driver, historyBox);

  const actions = [];
  if (driver.is_on_duty) {
    actions.push(el("button", {
      type: "button", class: "btn btn-secondary btn-sm",
      onclick: (event) => endShift(driver, event.currentTarget),
    }, icon("power"), "End shift"));
  }
  actions.push(driver.is_active
    ? el("button", { type: "button", class: "btn btn-ghost-danger btn-sm", onclick: (event) => setActive(driver, false, event.currentTarget) }, "Deactivate")
    : el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: (event) => setActive(driver, true, event.currentTarget) }, "Reactivate"));

  let className = "driver-card";
  if (driver.is_on_duty) className += " is-on";
  if (!driver.is_active) className += " is-inactive";
  const titleId = `driver-${driver.id}`;

  return el("article", { class: className, "aria-labelledby": titleId },
    el("div", { class: "driver-head" },
      el("span", { class: "driver-avatar", "aria-hidden": "true" }, initials(driver.full_name)),
      el("div", { class: "driver-name" },
        el("h3", { id: titleId }, driver.full_name),
        el("p", { class: "duty-badge" },
          el("span", { class: "dot", "aria-hidden": "true" }),
          driver.is_on_duty
            ? `On duty${driver.shift_started_at ? ` · since ${formatTime(driver.shift_started_at)}` : ""}`
            : "Off duty"),
      ),
      el("span", { class: driver.is_active ? "account-tag" : "account-tag is-off" }, driver.is_active ? "Active" : "Deactivated"),
    ),
    el("div", { class: "driver-contact" },
      el("a", { href: telUrl(driver.phone) }, icon("phone"), driver.phone),
      el("span", {}, icon("mail"), driver.email),
    ),
    el("dl", { class: "driver-stats" },
      el("div", {}, el("dt", {}, "On the road"), el("dd", {}, driver.on_the_road)),
      el("div", {}, el("dt", {}, "Delivered today"), el("dd", {}, driver.delivered_today)),
    ),
    el("div", { class: "driver-actions" }, historyButton, el("span", { class: "spacer" }), actions),
    historyBox,
  );
}

function renderSummary() {
  const onDuty = drivers.filter((d) => d.is_on_duty);
  const active = drivers.filter((d) => d.is_active);
  document.getElementById("duty-count").textContent = onDuty.length;
  document.getElementById("duty-names").textContent = onDuty.length
    ? onDuty.map((d) => d.full_name).join(", ")
    : "Nobody has started a shift yet.";
  document.getElementById("duty-summary").classList.toggle("is-on", onDuty.length > 0);
  document.getElementById("road-count").textContent = drivers.reduce((sum, d) => sum + d.on_the_road, 0);
  document.getElementById("delivered-count").textContent = drivers.reduce((sum, d) => sum + d.delivered_today, 0);
  document.getElementById("active-count").textContent =
    `${active.length}${drivers.length > active.length ? ` (+${drivers.length - active.length} off)` : ""}`;
  setDutyMeta(onDuty.length); // the line under "Drivers" in the menu
}

function render() {
  renderSummary();
  if (!drivers.length) {
    listBox.replaceChildren(emptyState("No drivers yet", "Add the first driver account so deliveries can go out.",
      { label: "Add driver", onclick: openAddDriver }));
    return;
  }
  listBox.replaceChildren(...drivers.map(driverCard));
}

async function loadDrivers({ firstLoad = false } = {}) {
  if (firstLoad) listBox.replaceChildren(...skeletonCards(3));
  try {
    drivers = await api("/api/admin/drivers");
    clearMessage(message);
    render();
  } catch (err) {
    if (firstLoad) listBox.replaceChildren();
    showMessage(message, `Couldn't load the drivers: ${err.message}`);
  } finally {
    listBox.setAttribute("aria-busy", "false");
  }
}

// ---------- Shift history ----------

async function loadHistory(driver, box) {
  box.replaceChildren(el("p", { class: "muted" }, "Loading shifts…"));
  try {
    const shifts = await api(`/api/admin/drivers/${driver.id}/shifts`);
    box.replaceChildren(shifts.length
      ? el("ol", { class: "shift-list" }, shifts.slice(0, 10).map((s) => el("li", {},
        el("span", { class: "shift-when" }, formatTime(s.started_at), " – ", s.ended_at ? formatTime(s.ended_at) : "now"),
        el("span", { class: s.ended_at ? "shift-len" : "shift-len is-live" }, s.ended_at ? duration(s.started_at, s.ended_at) : `on shift · ${duration(s.started_at)}`),
      )))
      : el("p", { class: "muted" }, "No shifts recorded yet."));
  } catch (err) {
    box.replaceChildren(el("p", { class: "message error" }, err.message));
  }
}

function toggleHistory(driver, button, box) {
  const open = box.hidden;
  box.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  if (open) {
    openHistories.add(driver.id);
    loadHistory(driver, box);
  } else {
    openHistories.delete(driver.id);
  }
}

// ---------- Actions ----------

async function endShift(driver, button) {
  const ok = await confirmDialog({
    title: `End ${driver.full_name}'s shift?`,
    message: "Use this if the driver forgot to end their shift. They can start a new one from their phone.",
    confirmLabel: "End shift",
  });
  if (!ok) return;
  try {
    await withBusy(button, "Ending…", () => api(`/api/admin/drivers/${driver.id}/end-shift`, { method: "POST" }));
    toast(`${driver.full_name}'s shift was ended.`);
  } catch (err) {
    toast(err.message, "error");
  }
  loadDrivers();
}

async function setActive(driver, active, button) {
  const ok = await confirmDialog(active
    ? {
      title: `Reactivate ${driver.full_name}?`,
      message: "They will be able to log in and take deliveries again.",
      confirmLabel: "Reactivate",
    }
    : {
      title: `Deactivate ${driver.full_name}?`,
      message: "They won't be able to log in anymore. Their past deliveries stay in the records. You can reactivate them later.",
      confirmLabel: "Deactivate",
      danger: true,
    });
  if (!ok) return;
  try {
    await withBusy(button, active ? "Reactivating…" : "Deactivating…",
      () => api(`/api/admin/drivers/${driver.id}`, { method: "PATCH", json: { is_active: active } }));
    toast(active ? `${driver.full_name} can log in again.` : `${driver.full_name} was deactivated.`);
  } catch (err) {
    toast(err.message, "error"); // e.g. "This driver still has deliveries on the road"
  }
  loadDrivers();
}

// ---------- Add driver ----------

/** Same rules as the customer sign-up form: 09XX XXX XXXX or +63 9XX XXX XXXX. */
function cleanPhone(value) {
  const cleaned = value.trim().replace(/[\s\-().]/g, "");
  return /^09\d{9}$/.test(cleaned) || /^\+639\d{9}$/.test(cleaned) ? cleaned : null;
}

/** A readable temporary password like "kq7m-Tz4p-w9xa" (no look-alike characters). */
function generatePassword() {
  const chars = "abcdefghjkmnpqrstuvwxyzACDEFHJKLMNPQRTUVWXY2346789";
  const random = crypto.getRandomValues(new Uint32Array(12));
  const text = Array.from(random, (n) => chars[n % chars.length]).join("");
  return `${text.slice(0, 4)}-${text.slice(4, 8)}-${text.slice(8)}`;
}

function openAddDriver() {
  const field = (id, label, input, hint) => {
    const error = el("p", { class: "field-error", id: `${id}-error`, hidden: true });
    input.id = id;
    input.setAttribute("aria-describedby", [hint && `${id}-hint`, `${id}-error`].filter(Boolean).join(" "));
    return {
      error,
      node: el("div", { class: "field" },
        el("label", { for: id }, label),
        input,
        hint && el("p", { class: "hint", id: `${id}-hint` }, hint),
        error),
    };
  };
  const nameInput = el("input", { autocomplete: "off", maxlength: "120", required: true });
  const phoneInput = el("input", { type: "tel", inputmode: "tel", autocomplete: "off", maxlength: "20", placeholder: "09XX XXX XXXX", required: true });
  const emailInput = el("input", { type: "email", inputmode: "email", autocomplete: "off", autocapitalize: "off", spellcheck: "false", required: true });
  const passwordInput = el("input", { type: "text", autocomplete: "new-password", spellcheck: "false", maxlength: "128", required: true, class: "ref-no" });
  passwordInput.value = generatePassword();

  const name = field("d-name", "Full name", nameInput);
  const phone = field("d-phone", "Mobile number", phoneInput, "The customer and the station call this number.");
  const email = field("d-email", "Email (used to log in)", emailInput);
  const password = field("d-password", "Temporary password", passwordInput, "At least 8 characters. Give it to the driver; they log in with it.");
  // Password extras: generate a new one, show/hide, copy
  const toggle = el("button", { type: "button", class: "btn btn-ghost btn-sm", "aria-pressed": "true" }, icon("eye-off"), "Hide");
  toggle.addEventListener("click", () => {
    const show = passwordInput.type === "password";
    passwordInput.type = show ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(show));
    toggle.replaceChildren(icon(show ? "eye-off" : "eye"), show ? "Hide" : "Show");
  });
  const passwordTools = el("div", { class: "password-tools" },
    el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => { passwordInput.value = generatePassword(); setError(password, passwordInput, ""); } }, icon("refresh"), "Generate"),
    toggle,
    el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => copyText(passwordInput.value, "Password") }, icon("copy"), "Copy"),
  );
  password.node.insertBefore(passwordTools, password.node.querySelector(".hint"));

  const alertBox = el("div", { class: "form-alert", role: "alert" });
  const submit = el("button", { type: "submit", class: "btn btn-primary btn-lg btn-block" }, icon("user-plus"), "Add driver");
  const form = el("form", { class: "add-driver-form", novalidate: true },
    name.node, phone.node, email.node, password.node, alertBox, submit);

  function setError(part, input, text) {
    part.error.hidden = !text;
    part.error.replaceChildren();
    if (text) part.error.append(icon("alert"), el("span", {}, text));
    if (text) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  function validate() {
    const problems = [
      [name, nameInput, nameInput.value.trim().length >= 2 ? "" : "Enter the driver's full name."],
      [phone, phoneInput, cleanPhone(phoneInput.value) ? "" : "Enter a Philippine mobile number, like 0917 123 4567."],
      [email, emailInput, /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput.value.trim()) ? "" : "Enter a valid email address."],
      [password, passwordInput, passwordInput.value.length >= 8 ? "" : "Use at least 8 characters."],
    ];
    let first = null;
    for (const [part, input, text] of problems) {
      setError(part, input, text);
      if (text && !first) first = input;
    }
    if (first) first.focus();
    return !first;
  }

  const sheet = openSheet({
    title: "Add a driver",
    subtitle: "Creates a driver account that can log in on a phone.",
    content: [form],
    initialFocus: nameInput,
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertBox.className = "form-alert";
    alertBox.replaceChildren();
    if (!validate()) return;
    const details = {
      full_name: nameInput.value.trim(),
      phone: cleanPhone(phoneInput.value),
      email: emailInput.value.trim(),
      password: passwordInput.value,
    };
    try {
      const created = await withBusy(submit, "Adding…", () => api("/api/admin/drivers", { method: "POST", json: details }));
      // Success: show the login details once, clearly, with copy buttons.
      sheet.setTitle("Driver added");
      sheet.body.replaceChildren(el("div", { class: "sheet-success" },
        el("span", { class: "success-icon" }, icon("check")),
        el("h3", { tabindex: "-1", id: "driver-done" }, `${created.full_name} can now log in`),
        el("p", {}, "Give these login details to the driver in person or by text. For safety, ask them to keep the password private."),
        el("dl", { class: "credentials" },
          el("div", {}, el("dt", {}, "Email"), el("dd", {}, el("span", { class: "ref-no" }, created.email),
            el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => copyText(created.email, "Email") }, icon("copy"), "Copy"))),
          el("div", {}, el("dt", {}, "Password"), el("dd", {}, el("span", { class: "ref-no" }, details.password),
            el("button", { type: "button", class: "btn btn-ghost btn-sm", onclick: () => copyText(details.password, "Password") }, icon("copy"), "Copy"))),
        ),
        el("p", { class: "hint" }, "This password is not shown again after you close this window."),
        el("button", { type: "button", class: "btn btn-primary", onclick: () => sheet.close() }, "Done"),
      ));
      sheet.body.querySelector("#driver-done").focus();
      loadDrivers();
    } catch (err) {
      if (err.status === 409) {
        setError(email, emailInput, err.message);
        emailInput.focus();
      } else if (err.status === 422 && Array.isArray(err.detail)) {
        alertBox.className = "form-alert is-shown";
        alertBox.replaceChildren(icon("alert"), el("span", {}, err.detail.map((d) => d.msg).join(" ")));
      } else {
        alertBox.className = "form-alert is-shown";
        alertBox.replaceChildren(icon("alert"), el("span", {}, err.message));
      }
    }
  });
}

document.getElementById("add-driver").addEventListener("click", openAddDriver);
refreshButton.addEventListener("click", () => withBusy(refreshButton, "Refreshing…", () => loadDrivers()));

loadDrivers({ firstLoad: true });
setInterval(() => {
  if (!document.hidden && !dialogIsOpen() && !userIsTyping()) loadDrivers();
}, 30000);
