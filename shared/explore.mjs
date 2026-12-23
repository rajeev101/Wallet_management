const palette = new Map([
  ["store", ["#e5e7ff", "#222894"]],
  ["order", ["#ffe1ef", "#a20b55"]],
  ["services", ["#d7f2ff", "#0756aa"]],
  ["rent", ["#fff0c7", "#aa4405"]],
  ["book-my-table", ["#e1f8d7", "#17652e"]],
  ["event-booking", ["#f1e3ff", "#551f95"]],
]);

export function cardColors(code) {
  const [surface, accent] = palette.get(code) || ["#e8efff", "#173783"];
  return { surface, accent };
}

export const skyline = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 144">
  <defs>
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#61cdff"/><stop offset=".58" stop-color="#effcff"/><stop offset="1" stop-color="#ffd875"/>
    </linearGradient>
  </defs>
  <rect width="360" height="144" fill="url(#sky)"/>
  <circle cx="78" cy="44" r="23" fill="#fff6b0"/>
  <path fill="#ffffff" d="M0 33q8-14 19-7q10-28 32-4q11-4 18 11zM108 18q4-8 11-6q10-18 24 1q10-2 13 5z"/>
  <path fill="#9ed9fb" d="M0 112V64h17v25h11V71h22v17h21V69h22v31h32V83h23v28h18V90h20v12h10V79h16v16h22V72h14v22h8V65h15v25h22V71h16v19h25V60h26v52z"/>
  <path fill="#5194d4" d="M152 112V98h21v9h36V91h16v10h22V85h16v14h16V77l10-9v33h25V83h12v18h34v11z"/>
  <path fill="#28af79" d="M0 119V98q10-15 24 0q22-26 42 7q30-5 35 8h145q14-14 32-7q8-12 20-6q6-16 25-8q19-22 37-6v33z"/>
  <path fill="#98632c" d="M22 112l3-48h5l2 48z"/>
  <g fill="#24ad53"><circle cx="16" cy="61" r="17"/><circle cx="40" cy="61" r="16"/><circle cx="28" cy="45" r="19"/></g>
  <circle fill="#78d944" cx="22" cy="43" r="14"/>
  <path fill="#245596" d="M0 112h360v32H0z"/>
  <path fill="#0c2978" d="M0 126q200 32 360-13v31H0z"/>
  <path stroke="#fff" stroke-width="2" stroke-dasharray="24 14" d="M0 127h360"/>
  <path fill="#ffd34a" d="M0 112q134 45 360-1v5q-201 52-360 1z"/>
  <g stroke="#112950" stroke-width="3" stroke-linejoin="round">
    <circle cx="69" cy="109" r="11" fill="#f2faff" stroke-width="6"/>
    <circle cx="144" cy="109" r="11" fill="#f2faff" stroke-width="6"/>
    <path fill="#ffb522" d="M49 102q6-20 22-20h27l11 19h13l5-22h8l11 14q-21 1-20 17H91q-4-12-15-12z"/>
    <path fill="#193475" d="M45 62h32v28H45z"/>
    <path fill="#ffd64f" stroke="none" d="M56 62h10v12l-5-3-5 3z"/>
    <path fill="#0e2666" d="M79 81h22l15 6-3 14h-9l1-9-25-2z"/>
    <path fill="#1666d6" d="M78 82q-2-30 15-30l9 6 5 24z"/>
    <path fill="#ffba72" d="M99 60l12 10 15-2 1 6-20 3-13-10z"/>
    <circle cx="97" cy="44" r="11" fill="#ffba72"/>
    <path fill="#ffbe24" d="M84 49q-4-16 11-19 11-1 15 9l5 2-19 2-4 9z"/>
    <path stroke-linecap="round" fill="none" d="M124 70h7l1 10"/>
  </g>
</svg>`;
