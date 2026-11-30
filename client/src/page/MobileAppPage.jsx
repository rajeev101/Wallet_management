import AuthBanner from "../components/common/AuthBanner";

export default function MobileAppPage({ setPage }) {
  return (
    <div className="login-page-shell">
      <div className="login-container">
        <AuthBanner />
        <div className="form-section">
          <div className="auth-form">
            <h1>Use the MA-PA Wallet app</h1>
            <p>Student and Customer sign-in and registration are available in the mobile app only.</p>
            <p className="switch-text">
              Vendor?
              <button className="link-button" type="button" onClick={() => setPage("vendor-login")}>Vendor Sign In</button>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}