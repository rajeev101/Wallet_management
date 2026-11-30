import { useState } from "react";
import { loginUser } from "../../api/auth";
import InputField from "../common/InputField";
import PasswordInput from "../common/PasswordInput";
import Button from "../common/Button";

function LoginForm({ setPage, accountType }) {
  const isVendor = accountType === "vendor";
  const loginRole = isVendor ? "vendor" : accountType || "student";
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
    setIsSubmitting(true);

    sessionStorage.removeItem("cpacToken");
    sessionStorage.removeItem("cpacUserType");
    sessionStorage.removeItem("cpacUser");

    try {
      const data = await loginUser(isVendor ? { ...form, accountType: "vendor" } : form);
      if (!data?.success || !data.token || !data.user) {
        throw new Error(data?.message || "Unable to sign in. Please try again.");
      }
      const safeUser = { ...(data.user || {}) };
      delete safeUser.password;
      if (safeUser.accountType !== "vendor") {
        throw new Error("Student and Customer accounts must use the MA-PA Wallet mobile app. Admins must use the Admin login.");
      }
      sessionStorage.setItem("cpacToken", data.token);
      sessionStorage.setItem("cpacUserType", safeUser.accountType);
      sessionStorage.setItem("cpacUser", JSON.stringify(safeUser));
      setPage(
        safeUser.accountType === "customer"
          ? "customer-dashboard"
          : safeUser.accountType === "vendor"
            ? "vendor-dashboard"
            : "dashboard"
      );
    } catch (error) {
      setStatus(error.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form className="auth-form" onSubmit={handleSubmit}>
      <h1>{isVendor ? "Vendor Sign In" : "Sign In"}</h1>

      <InputField
        label="Email Address"
        name="email"
        type="email"
        placeholder="Enter your email address"
        value={form.email}
        onChange={handleChange}
        autoComplete="email"
      />

      <PasswordInput
        label="Password"
        name="password"
        placeholder="Enter your password"
        value={form.password}
        onChange={handleChange}
        autoComplete="current-password"
      />

      <div className="row">
        <label>
          <input type="checkbox" />
          Remember me
        </label>

        <button
          className="link-button"
          type="button"
          onClick={() => {
            sessionStorage.setItem("cpacRecoveryRole", loginRole);
            sessionStorage.removeItem("cpacResetToken");
            setPage("forgot");
          }}
        >
          Forgot Password?
        </button>
      </div>

      <Button text={isSubmitting ? "Signing In..." : "Sign In"} disabled={isSubmitting} />

      {status && <p className="form-status">{status}</p>}

      <p className="switch-text">
        Student or Customer?
        <button className="link-button" type="button" onClick={() => setPage("login")}>
          Use the Mobile App
        </button>
      </p>

    </form>
  );
}

export default LoginForm;
