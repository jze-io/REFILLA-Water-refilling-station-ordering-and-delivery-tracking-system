/*
 * Login and registration page. After logging in, each role goes to its own page.
 *
 * Forms use `novalidate`, so the browser's own pop-up bubbles never appear;
 * instead each field shows a friendly message underneath it:
 *   - a field is checked when you leave it (blur) and when you submit,
 *   - after its first check it re-checks while you type, so the message
 *     disappears as soon as the value is fixed.
 * Messages are added with textContent / el(), never as HTML.
 */

const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");
const tabs = [tabLogin, tabRegister];
const tabList = document.querySelector("[role=tablist]");

const loginEmail = document.getElementById("login-email");
const loginPassword = document.getElementById("login-password");
const loginAlert = document.getElementById("login-alert");
const loginSubmit = document.getElementById("login-submit");

const regName = document.getElementById("reg-name");
const regPhone = document.getElementById("reg-phone");
const regEmail = document.getElementById("reg-email");
const regPassword = document.getElementById("reg-password");
const regConfirm = document.getElementById("reg-confirm");
const registerAlert = document.getElementById("register-alert");
const registerSubmit = document.getElementById("register-submit");
const stepBack = document.getElementById("step-back");

const MIN_PASSWORD = 8; // the server's rule
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Already logged in? Skip straight to the right page.
if (Session.token && Session.user) {
  window.location.href = HOME_PAGE[Session.user.role];
}

// ---------- Small helpers ----------

/** Wait a little (used for the short "Account created" moment). */
function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Clean a Philippine mobile number: remove spaces, dashes, dots and brackets.
 * Returns the cleaned number ("09171234567" or "+639171234567"), or null if
 * it is not a valid PH mobile number.
 */
function cleanPhone(value) {
  const cleaned = value.trim().replace(/[\s\-().]/g, "");
  if (/^09\d{9}$/.test(cleaned) || /^\+639\d{9}$/.test(cleaned)) return cleaned;
  return null;
}

/** "09171234567" -> "0917 123 4567", "+639171234567" -> "+63 917 123 4567" */
function formatPhone(cleaned) {
  if (cleaned.startsWith("+63")) {
    const rest = cleaned.slice(3);
    return `+63 ${rest.slice(0, 3)} ${rest.slice(3, 6)} ${rest.slice(6)}`;
  }
  return `${cleaned.slice(0, 4)} ${cleaned.slice(4, 7)} ${cleaned.slice(7)}`;
}

function emailProblem(value, emptyText) {
  const email = value.trim();
  if (!email) return emptyText;
  if (!EMAIL_PATTERN.test(email)) return "That doesn't look like an email address. Example: name@example.com";
  return "";
}

/*
 * One rule per field. Each returns "" when the value is fine, or the message
 * to show under the field. `showValid` adds a small check mark when correct.
 */
const FIELD_RULES = {
  "login-email": { check: (v) => emailProblem(v, "Enter the email you signed up with."), showValid: true },
  "login-password": { check: (v) => (v ? "" : "Enter your password."), showValid: false },
  "reg-name": { check: (v) => (v.trim().length >= 2 ? "" : "Enter your full name."), showValid: true },
  "reg-phone": {
    check: (v) => {
      if (!v.trim()) return "Enter your mobile number.";
      return cleanPhone(v) ? "" : "Enter a Philippine mobile number, like 0917 123 4567 or +63 917 123 4567.";
    },
    showValid: true,
  },
  "reg-email": { check: (v) => emailProblem(v, "Enter your email address."), showValid: true },
  "reg-password": {
    check: (v) => {
      if (!v) return "Create a password.";
      const missing = MIN_PASSWORD - v.length;
      return missing > 0 ? `Use at least ${MIN_PASSWORD} characters (${missing} more to go).` : "";
    },
    showValid: false, // the checklist below already shows this
  },
  "reg-confirm": {
    check: (v) => {
      if (!v) return "Type your password again.";
      return v === regPassword.value ? "" : "The passwords don't match.";
    },
    showValid: true,
  },
};

/**
 * Show (or clear, when `text` is empty) the message under a field.
 * `extra` is an optional element, e.g. the "Log in instead" button.
 */
function setFieldError(input, text, extra = null) {
  const box = document.getElementById(`${input.id}-error`);
  const wrap = input.closest(".input-wrap");
  if (text) {
    input.setAttribute("aria-invalid", "true");
    box.replaceChildren(icon("alert"), el("span", {}, text));
    if (extra) box.append(extra); // (replaceChildren would print "null" for a missing extra)
    box.hidden = false;
    wrap.classList.remove("is-valid");
  } else {
    input.removeAttribute("aria-invalid");
    box.replaceChildren(); // empty, so screen readers don't read an old message
    box.hidden = true;
  }
}

/** Check one field now. Returns true when it is fine. */
function validateField(input) {
  // Keep a message from the server (e.g. "email already exists") until the value is changed.
  if (input.dataset.serverError !== undefined) {
    if (input.dataset.serverError === input.value) return false;
    delete input.dataset.serverError;
  }
  const rule = FIELD_RULES[input.id];
  const problem = rule.check(input.value);
  setFieldError(input, problem);
  input.closest(".input-wrap").classList.toggle("is-valid", !problem && rule.showValid);
  input.dataset.checked = "true"; // from now on, re-check while typing
  return !problem;
}

/** Check several fields; focus the first wrong one. Returns true if all are fine. */
function validateFields(inputs) {
  let firstBad = null;
  for (const input of inputs) {
    if (!validateField(input) && !firstBad) firstBad = input;
  }
  if (firstBad) firstBad.focus();
  return !firstBad;
}

// Wire up blur / input checking for every field that has a rule.
for (const id of Object.keys(FIELD_RULES)) {
  const input = document.getElementById(id);
  input.addEventListener("blur", () => {
    // Leaving an empty field you never typed in is not an error (yet).
    if (input.value !== "" || input.dataset.checked) validateField(input);
    if (input === regPhone) {
      const cleaned = cleanPhone(regPhone.value);
      if (cleaned) regPhone.value = formatPhone(cleaned); // tidy spacing once you leave the field
    }
  });
  input.addEventListener("input", () => {
    if (input.dataset.checked) validateField(input);
  });
}
// Changing the password re-checks the confirmation (if it was checked before).
regPassword.addEventListener("input", () => {
  if (regConfirm.dataset.checked) validateField(regConfirm);
});

/** Show a message for the whole form (server problems). Empty text hides it. */
function setFormAlert(box, text) {
  if (!text) {
    box.className = "form-alert";
    box.replaceChildren();
    return;
  }
  box.className = "form-alert is-shown";
  box.replaceChildren(icon("alert"), el("span", {}, text));
}

// ---------- Tabs: "Log in" / "Create account" ----------

const TAB_TEXT = {
  login: { title: "Welcome back", subtitle: "Log in to order water and follow your delivery." },
  register: { title: "Create your account", subtitle: "Two quick steps, then you can order right away." },
};

/** Show one tab's form. `moveFocus` is true when the keyboard was used. */
function showTab(tab, moveFocus = false) {
  const showLogin = tab === tabLogin;
  const wasLogin = !loginForm.hidden;

  // Carry the email over, so nobody has to type it twice.
  if (showLogin && !wasLogin && regEmail.value.trim()) loginEmail.value = regEmail.value.trim();
  if (!showLogin && wasLogin && loginEmail.value.trim()) regEmail.value = loginEmail.value.trim();

  loginForm.hidden = !showLogin;
  registerForm.hidden = showLogin;
  for (const t of tabs) {
    const selected = t === tab;
    t.setAttribute("aria-selected", String(selected));
    t.tabIndex = selected ? 0 : -1; // only the selected tab is in the Tab order
  }
  tabList.classList.toggle("is-second", !showLogin); // slides the highlight
  const text = TAB_TEXT[showLogin ? "login" : "register"];
  document.getElementById("auth-title").textContent = text.title;
  document.getElementById("auth-subtitle").textContent = text.subtitle;
  setFormAlert(loginAlert, "");
  setFormAlert(registerAlert, "");
  if (moveFocus) tab.focus();
}

tabLogin.addEventListener("click", () => showTab(tabLogin));
tabRegister.addEventListener("click", () => showTab(tabRegister));

// Arrow keys move between tabs (the standard keyboard pattern for tabs).
tabList.addEventListener("keydown", (event) => {
  const index = tabs.indexOf(document.activeElement);
  if (index === -1) return;
  let next = null;
  if (event.key === "ArrowRight") next = tabs[(index + 1) % tabs.length];
  if (event.key === "ArrowLeft") next = tabs[(index - 1 + tabs.length) % tabs.length];
  if (event.key === "Home") next = tabs[0];
  if (event.key === "End") next = tabs[tabs.length - 1];
  if (next) {
    event.preventDefault();
    showTab(next, true);
  }
});

// ---------- Show / hide password ----------

document.querySelectorAll(".password-toggle").forEach((button) => {
  const input = document.getElementById(button.getAttribute("aria-controls"));
  button.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.setAttribute("aria-pressed", String(show));
    button.setAttribute("aria-label", show ? "Hide password" : "Show password");
    button.replaceChildren(icon(show ? "eye-off" : "eye"));
  });
});

// ---------- Caps Lock warning on password fields ----------

document.querySelectorAll("input[type=password]").forEach((input) => {
  const hint = document.getElementById(`${input.id}-caps`);
  function update(event) {
    const capsOn = Boolean(event.getModifierState && event.getModifierState("CapsLock"));
    if (capsOn === !hint.hidden) return; // nothing changed
    hint.hidden = !capsOn;
    // The text only exists while shown, so it is never read out by mistake.
    if (capsOn) hint.replaceChildren(icon("alert"), el("span", {}, "Caps Lock is on"));
    else hint.replaceChildren();
  }
  input.addEventListener("keydown", update);
  input.addEventListener("keyup", update);
  input.addEventListener("blur", () => {
    hint.hidden = true;
    hint.replaceChildren();
  });
});

// ---------- Password checklist and strength meter ----------

const strengthBox = document.getElementById("password-strength");
const strengthText = document.getElementById("password-strength-text");
const STRENGTH_WORDS = ["—", "Too short", "Weak", "Okay", "Strong"];

function updatePasswordHelp() {
  const value = regPassword.value;
  const rules = {
    length: value.length >= MIN_PASSWORD,
    number: /\d/.test(value),
    letter: /[a-z]/i.test(value),
    extra: /[^a-z0-9]/i.test(value) || value.length >= 12,
  };
  for (const item of document.querySelectorAll(".checklist li")) {
    const met = rules[item.dataset.rule];
    item.classList.toggle("is-met", met);
    item.querySelector(".rule-state").textContent = met ? "done" : "not yet";
  }

  // Level: 0 = empty, 1 = too short, 2 = weak, 3 = okay, 4 = strong
  let level = 0;
  if (value) {
    const tips = [rules.number, rules.letter, rules.extra].filter(Boolean).length;
    if (!rules.length) level = 1;
    else if (tips <= 1) level = 2;
    else if (tips === 2) level = 3;
    else level = 4;
  }
  if (strengthBox.dataset.level !== String(level)) {
    strengthBox.dataset.level = String(level);
    strengthText.textContent = `Strength: ${STRENGTH_WORDS[level]}`; // read out only when it changes
  }
}
regPassword.addEventListener("input", updatePasswordHelp);

// ---------- Create account: two short steps ----------

let registerStep = 1;

/** Show step 1 ("About you") or step 2 ("Your account"). */
function showStep(step, { focus = true } = {}) {
  registerStep = step;
  document.getElementById("step-1").hidden = step !== 1;
  document.getElementById("step-2").hidden = step !== 2;
  document.getElementById("step-bar-2").classList.toggle("is-on", step === 2);
  document.getElementById("step-count").textContent =
    step === 1 ? "Step 1 of 2" : "Step 2 of 2";
  stepBack.hidden = step === 1;
  registerSubmit.replaceChildren(...(step === 1
    ? ["Next", icon("chevron-right")]
    : ["Create account"]));
  setFormAlert(registerAlert, "");
  if (!focus) return;
  if (step === 1) regName.focus();
  else if (regEmail.value.trim() && !regEmail.getAttribute("aria-invalid")) regPassword.focus();
  else regEmail.focus();
}
showStep(1, { focus: false });
stepBack.addEventListener("click", () => showStep(1));

// ---------- Price shown on the welcome panel (public endpoint) ----------

api("/api/pricing")
  .then((pricing) => {
    document.getElementById("price-value").textContent = money(pricing.refill_price);
    document.getElementById("price-tag").hidden = false;
  })
  .catch(() => { /* not important: the tag simply stays hidden */ });

// ---------- Submitting ----------

let submitting = false; // blocks a second submit while one is running

async function logIn(email, password) {
  // The login endpoint expects form fields named "username" and "password".
  const data = await api("/api/auth/login", {
    method: "POST",
    form: { username: email, password },
  });
  Session.save(data);
  window.location.href = HOME_PAGE[data.user.role];
}

/** Turn a login error into a friendly sentence. */
function loginErrorText(err) {
  if (err.status === 401) return "Incorrect email or password. Check both and try again.";
  if (err.status === 403) return "This account is disabled. Please ask the station admin for help.";
  return err.message;
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault(); // stop the browser from reloading the page
  if (submitting) return;
  setFormAlert(loginAlert, "");
  if (!validateFields([loginEmail, loginPassword])) return;

  submitting = true;
  try {
    await withBusy(loginSubmit, "Logging in…", () => logIn(loginEmail.value.trim(), loginPassword.value));
  } catch (err) {
    setFormAlert(loginAlert, loginErrorText(err));
    if (err.status === 401) {
      loginPassword.select(); // ready to retype the password
      loginPassword.focus();
    }
  } finally {
    submitting = false;
  }
});

// Which input each server field name belongs to (for 422 validation errors).
const SERVER_FIELDS = { full_name: regName, phone: regPhone, email: regEmail, password: regPassword };

/** Put the server's complaint next to the right field, if we can tell which one. */
function showRegisterError(err) {
  if (err.status === 409) {
    // Email already registered: offer to log in with it instead.
    const button = el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: logInInstead }, "Log in instead");
    setFieldError(regEmail, "An account with this email already exists.", button);
    regEmail.dataset.serverError = regEmail.value;
    regEmail.focus();
    return;
  }
  if (err.status === 422 && Array.isArray(err.detail)) {
    let firstInput = null;
    const general = [];
    for (const problem of err.detail) {
      const input = SERVER_FIELDS[problem.loc[problem.loc.length - 1]];
      if (input) {
        setFieldError(input, problem.msg);
        input.dataset.serverError = input.value;
        if (!firstInput) firstInput = input;
      } else {
        general.push(problem.msg);
      }
    }
    if (firstInput) {
      // Go back to step 1 if the problem is there (name or phone).
      if (firstInput === regName || firstInput === regPhone) showStep(1, { focus: false });
      firstInput.focus();
    }
    if (general.length) setFormAlert(registerAlert, general.join(" "));
    return;
  }
  setFormAlert(registerAlert, err.message);
}

/** "Log in instead": switch tabs with the email filled in, ready for the password. */
function logInInstead() {
  const email = regEmail.value.trim();
  showTab(tabLogin);
  loginEmail.value = email;
  validateField(loginEmail);
  loginPassword.focus();
}

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submitting) return;
  setFormAlert(registerAlert, "");

  // Step 1: check name + phone, then move on (Enter works the same as "Next").
  if (registerStep === 1) {
    if (validateFields([regName, regPhone])) showStep(2);
    return;
  }

  if (!validateFields([regEmail, regPassword, regConfirm])) return;

  const email = regEmail.value.trim();
  const password = regPassword.value;
  submitting = true;
  try {
    await withBusy(registerSubmit, "Creating account…", () => api("/api/auth/register", {
      method: "POST",
      json: {
        full_name: regName.value.trim(),
        phone: cleanPhone(regPhone.value), // digits only (keeps a leading +)
        email,
        password, // the "confirm password" box is never sent
      },
    }));
  } catch (err) {
    showRegisterError(err);
    submitting = false;
    return;
  }

  // Success: a short "Account created" moment, then log straight in.
  registerSubmit.disabled = true;
  registerSubmit.classList.add("is-success");
  registerSubmit.replaceChildren(icon("check"), "Account created");
  await pause(reducedMotion() ? 300 : 900);
  try {
    await withBusy(registerSubmit, "Logging you in…", () => logIn(email, password));
  } catch (err) {
    // Very unlikely: the account exists, so send them to the Log in tab.
    registerSubmit.classList.remove("is-success");
    showStep(1, { focus: false });
    showTab(tabLogin);
    loginEmail.value = email;
    setFormAlert(loginAlert, `Your account was created, but logging in failed: ${err.message}`);
    loginPassword.focus();
  } finally {
    submitting = false;
  }
});

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
