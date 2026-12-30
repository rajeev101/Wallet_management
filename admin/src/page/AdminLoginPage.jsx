import { useState } from "react";
import { adminLogin, isAdminPortalRole } from "../api/auth";
import Button from "../components/common/Button";
import InputField from "../components/common/InputField";
import Logo from "../components/common/Logo";
import PasswordInput from "../components/common/PasswordInput";
import { getClientUrl } from "../utils/clientUrl";

function AdminLoginPage({ setPage }) {
  const [form, setForm] = useState({
    email: "",
    password: "",
  });
  const [status, setStatus] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleChange = (event) => {
    setForm({
      ...form,
      [event.target.name]: event.target.value,
    });
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setStatus("");

    if (!form.email.trim() || !form.password.trim()) {
      setStatus("Please enter your email and password.");
      return;
    }

    setIsSubmitting(true);

    sessionStorage.removeItem("cpacToken");
    sessionStorage.removeItem("cpacUserType");
    sessionStorage.removeItem("cpacUser");

    try {
      const data = await adminLogin(form);
      const safeUser = { ...(data.user || {}) };
      delete safeUser.password;

      if (!data?.success || !data.token || !safeUser.accountType) {
        throw new Error(data?.message || "Unable to sign in. Please try again.");
      }

      if (!isAdminPortalRole(safeUser.accountType)) {
        setStatus("Access denied. Admin credentials are required.");
        sessionStorage.removeItem("cpacToken");
        sessionStorage.removeItem("cpacUserType");
        sessionStorage.removeItem("cpacUser");
        return;
      }

      sessionStorage.setItem("cpacToken", data.token);
      sessionStorage.setItem("cpacUserType", safeUser.accountType);
      sessionStorage.setItem("cpacUser", JSON.stringify(safeUser));
      setPage("admin-dashboard");
    } catch (error) {
      setStatus(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="admin-login-page">
      <div className="admin-login-card">
        <Logo />
        <form className="auth-form" onSubmit={handleSubmit}>
          <h1>Admin Login</h1>
          <p>Secure access for system administrators.</p>

          <InputField
            label="Email Address"
            name="email"
            type="email"
            placeholder="admin@example.com"
            value={form.email}
            onChange={handleChange}
            autoComplete="email"
          />

          <PasswordInput
            label="Password"
            name="password"
            placeholder="Enter admin password"
            value={form.password}
            onChange={handleChange}
            autoComplete="current-password"
          />

          <Button text={isSubmitting ? "Signing In..." : "Sign In as Admin"} disabled={isSubmitting} />

          {status && <p className="form-status">{status}</p>}

          <p className="switch-text">
            Are you a student?
            <button
              className="link-button"
              type="button"
              onClick={() => {
                window.location.href = getClientUrl("/login");
              }}
            >
              Student Login
            </button>
          </p>
        </form>
      </div>
    </div>
  );
}

export default AdminLoginPage;
