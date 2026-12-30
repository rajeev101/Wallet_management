import { useState } from "react";
import { activateReviewer, adminLogin, isAdminPortalRole } from "../api/auth";
import { deliveryEnabled } from "../api/admin";
import Button from "../components/common/Button";
import InputField from "../components/common/InputField";
import Logo from "../components/common/Logo";
import PasswordInput from "../components/common/PasswordInput";
import { getClientUrl } from "../utils/clientUrl";

function AdminLoginPage({ setPage }) {
  const [setup, setSetup] = useState(false);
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
      if (setup) {
        if (form.password !== form.confirm) {
          setStatus("Passwords do not match.");
          return;
        }
        await activateReviewer({ email: form.email, code: form.code?.trim(), password: form.password });
        setForm({ email: form.email, password: "" });
        setSetup(false);
        setStatus("Reviewer account activated. Sign in with your new password.");
        return;
      }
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
          <h1>{setup ? "Set up reviewer" : "Admin Login"}</h1>
          <p>{setup ? "Use your latest email invitation within 30 minutes. Choose an 8–16 character password." : "Secure access for administrators and funding reviewers."}</p>

          <InputField
            label="Email Address"
            name="email"
            type="email"
            placeholder="admin@example.com"
            value={form.email}
            onChange={handleChange}
            autoComplete="email"
          />

          {setup && <InputField label="Invitation code" name="code" type="password"
            value={form.code || ""} onChange={handleChange} autoComplete="one-time-code" />}
          <PasswordInput
            key={setup ? "new" : "current"}
            label={setup ? "New password" : "Password"}
            name="password"
            placeholder={setup ? "Choose a password" : "Enter admin password"}
            value={form.password}
            onChange={handleChange}
            autoComplete={setup ? "new-password" : "current-password"}
          />
          {setup && <PasswordInput label="Confirm password" name="confirm" value={form.confirm || ""}
            onChange={handleChange} autoComplete="new-password" />}

          <Button text={setup ? (isSubmitting ? "Activating..." : "Activate reviewer") :
            (isSubmitting ? "Signing In..." : "Sign In as Admin")} disabled={isSubmitting} />

          {status && <p role="status" className="form-status">{status}</p>}
          {deliveryEnabled && <button className="link-button" type="button" disabled={isSubmitting} onClick={() => {
            setStatus("");
            setForm({ email: form.email, password: "" });
            setSetup(!setup);
          }}>{setup ? "Back to sign in" : "Set up reviewer"}</button>}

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
