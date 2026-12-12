/* Login and registration page. After logging in, each role goes to its own page. */

const message = document.getElementById("message");
const loginForm = document.getElementById("login-form");
const registerForm = document.getElementById("register-form");
const tabLogin = document.getElementById("tab-login");
const tabRegister = document.getElementById("tab-register");

// Already logged in? Skip straight to the right page.
if (Session.token && Session.user) {
  window.location.href = HOME_PAGE[Session.user.role];
}

function showTab(showLogin) {
  loginForm.hidden = !showLogin;
  registerForm.hidden = showLogin;
  tabLogin.setAttribute("aria-selected", showLogin);
  tabRegister.setAttribute("aria-selected", !showLogin);
  message.textContent = "";
}
tabLogin.addEventListener("click", () => showTab(true));
tabRegister.addEventListener("click", () => showTab(false));

async function logIn(email, password) {
  // The login endpoint expects form fields named "username" and "password".
  const data = await api("/api/auth/login", {
    method: "POST",
    form: { username: email, password },
  });
  Session.save(data);
  window.location.href = HOME_PAGE[data.user.role];
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault(); // stop the browser from reloading the page
  try {
    await logIn(
      document.getElementById("login-email").value,
      document.getElementById("login-password").value,
    );
  } catch (err) {
    showMessage(message, err.message);
  }
});

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("reg-email").value;
  const password = document.getElementById("reg-password").value;
  try {
    await api("/api/auth/register", {
      method: "POST",
      json: {
        full_name: document.getElementById("reg-name").value,
        phone: document.getElementById("reg-phone").value,
        email,
        password,
      },
    });
    await logIn(email, password); // log straight in after signing up
  } catch (err) {
    showMessage(message, err.message);
  }
});
