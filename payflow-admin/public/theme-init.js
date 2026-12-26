/**
 * Applies the saved theme (mode + accent) before first paint, so there is no
 * flash of the default theme on load.
 *
 * This lives in an external file rather than an inline <script> in index.html
 * on purpose: it is what allows the Content-Security-Policy in server/app.js to
 * drop 'unsafe-inline' from script-src. Keep it external. An inline <script>
 * here (or an inline event handler anywhere) will be blocked by CSP at runtime.
 *
 * It is still render-blocking in <head>, so it runs before first paint exactly
 * as the inline version did.
 */
(function () {
  try {
    var d = document.documentElement;

    // Resolve per-user theme keys so each user sees their own preference.
    // The active user email is persisted by the auth service on login.
    var uid = localStorage.getItem('payflow-active-user') || '';
    var uPrefix = uid ? 'payflow-theme-' + uid + '-' : '';

    // Read mode — only from user-scoped keys (no shared fallback)
    var mode = localStorage.getItem(uPrefix + 'theme-mode');
    if (mode === 'dark') {
      d.classList.add('theme-dark');
      var dv = localStorage.getItem(uPrefix + 'dark-variant');
      if (dv === 'oled') { d.classList.add('theme-oled'); }
      else if (dv === 'midnight') { d.classList.add('theme-midnight'); }
      else if (dv === 'dim') { d.classList.add('theme-dim'); }
    }

    // Read accent — only from user-scoped keys (no shared fallback)
    var a = localStorage.getItem(uPrefix + 'accent');
    if (a && /^#[0-9a-fA-F]{6}$/.test(a)) {
      var n = parseInt(a.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
      var dk = '#' + [r, g, b].map(function (x) { return ('0' + Math.round(x * 0.78).toString(16)).slice(-2); }).join('');
      var s = d.style;
      s.setProperty('--color_primary', a);
      s.setProperty('--primary-color', a);
      s.setProperty('--color_border_primary', a);
      s.setProperty('--color_radio_colour', a);
      s.setProperty('--color_primary_dark', dk);
      s.setProperty('--primary-color-dark', dk);
      s.setProperty('--techno-glow', 'rgba(' + r + ',' + g + ',' + b + ',0.42)');
    }
  } catch (e) {
    window.console && window.console.warn('Theme init failed (storage unavailable):', e);
  }
})();
