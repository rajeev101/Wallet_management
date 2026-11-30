const path = require('node:path');
const branding = require('../../../shared/branding.json');

const logoAttachment = () => ({
  filename: 'ma-pa-logo.png',
  path: path.resolve(__dirname, '../../../shared/assets/ma-pa-logo.png'),
  cid: 'ma-pa-logo',
});

const emailHeader = () => `<div style="background:${branding.colors.primaryDark};color:#ffffff;padding:24px;text-align:center;border-radius:8px 8px 0 0;">
  <img src="cid:ma-pa-logo" alt="${branding.name}" width="150" height="${Math.round(150 / branding.logoAspectRatio)}" style="display:block;margin:0 auto 12px;object-fit:contain;">
  <h1 style="margin:0;font-family:Nunito,'Trebuchet MS',sans-serif;font-size:28px;font-weight:800;letter-spacing:0;">${branding.name}</h1>
  <p style="margin:6px 0 0;font-size:14px;">${branding.tagline}</p>
</div>`;

module.exports = { ...branding, logoAttachment, emailHeader };