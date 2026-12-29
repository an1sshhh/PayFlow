// Sets the theme before the first paint. A file of its own because the content security policy forbids
// inline scripts. Keep in step with src/app/ui/theme/theme.service.ts, which takes over afterwards.
(function () {
  var choice = null;
  try {
    choice = localStorage.getItem('payflow-theme');
  } catch (e) {
    // Storage is blocked: light, the default
  }
  var dark = choice === 'dark' || (choice === 'device' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  var bar = document.querySelector('meta[name="theme-color"]');
  if (bar && dark) bar.setAttribute('content', '#160d1a');
})();
