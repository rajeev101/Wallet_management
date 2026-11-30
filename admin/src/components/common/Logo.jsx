import branding from '../../../../shared/branding.json';
import logo from '../../../../shared/assets/ma-pa-logo.png';

function Logo({ variant = "dark", subtitle = branding.tagline }) {
  return (
    <div className={`logo ${variant === "light" ? "logo-light" : ""}`}>
      <div className="logo-icon" aria-hidden="true">
        <img src={logo} alt="" width="84" height={84 / branding.logoAspectRatio} />
      </div>

      <div>
        <h2>{branding.name}</h2>
        <p>{subtitle}</p>
      </div>
    </div>
  );
}

export default Logo;
