import branding from './branding.json';

export const applyBranding = () => {
  for (const [name, color] of Object.entries(branding.colors)) {
    const token = name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
    document.documentElement.style.setProperty(`--brand-${token}`, color);
  }
  document.documentElement.style.setProperty('--brand-font-family', `"${branding.typography.family}", sans-serif`);
};

export default branding;