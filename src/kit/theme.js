/* MaggotClaw design kit: the Light / Dark / System switch for web programs (App Standard, section 1.1).
 *
 * Load it in <head> BEFORE the stylesheets, as a normal script (not defer, not module), so the saved side is set
 * before the first paint:
 *
 *   <html data-mc-app="tether" data-mc-default="light">      data-mc-default: light for websites, dark for desktop
 *   <script src="theme.js"></script>                         programs and game tools (dark if left out)
 *
 * Put the controls anywhere, this file fills them in and keeps them in step:
 *   <button data-mc-theme-toggle></button>                   quick toggle for the top bar or a menu
 *   <div data-mc-theme-switch></div>                         Light / Dark / System choice for settings
 * Their look is in theme.css (it reads only the kit's variables).
 *
 * In script: MCTheme.get() the choice, MCTheme.shown() 'light' or 'dark', MCTheme.set('light'|'dark'|'system'),
 * MCTheme.step(). Each change fires a 'mc-themechange' event on document, with detail {mode, shown}, for anything
 * CSS cannot reach (a canvas, a chart, a native window).
 *
 * The choice is saved per browser or per PC in localStorage. Pages on a port that changes each run (pywebview's own
 * server) add data-mc-store="cookie" to <html>, because cookies ignore the port; pywebview then needs
 * webview.start(private_mode=False, storage_path=...). Anything else can pass its own store:
 * MCTheme.store = {read(): mode, write(mode)}, then MCTheme.reload().
 */
(function () {
  'use strict';
  var root = document.documentElement;
  var MODES = ['light', 'dark', 'system'];
  var NAMES = { light: 'Light', dark: 'Dark', system: 'System' };
  var app = root.getAttribute('data-mc-app') || 'program';
  var first = root.getAttribute('data-mc-default') || 'dark';
  var KEY = 'mc-theme:' + app;
  var COOKIE = 'mc-theme-' + app.replace(/[^\w-]/g, '');
  var useCookie = root.getAttribute('data-mc-store') === 'cookie';
  var query = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  var api = window.MCTheme = { store: null };

  function read() {
    try {
      var v;
      if (api.store) v = api.store.read();
      else if (useCookie) v = (document.cookie.match(new RegExp('(?:^|; )' + COOKIE + '=([a-z]+)')) || [])[1];
      else v = localStorage.getItem(KEY);
      return MODES.indexOf(v) >= 0 ? v : first;
    } catch (e) { return first; }
  }
  function write(mode) {
    try {
      if (api.store) api.store.write(mode);
      else if (useCookie) document.cookie = COOKIE + '=' + mode + '; path=/; max-age=315360000; SameSite=Lax';
      else localStorage.setItem(KEY, mode);
    } catch (e) { /* this run only */ }
  }
  function shown(mode) {
    return mode === 'system' ? (query && query.matches ? 'light' : 'dark') : mode;
  }
  function paint(mode) {
    root.setAttribute('data-theme', mode);
    var m = document.querySelector('meta[name="color-scheme"]');
    if (m) m.setAttribute('content', mode === 'system' ? 'light dark' : mode);
  }
  function sync() {
    var mode = api.mode;
    var toggles = document.querySelectorAll('[data-mc-theme-toggle]');
    for (var i = 0; i < toggles.length; i++) {
      toggles[i].textContent = 'Theme: ' + NAMES[mode];
      toggles[i].setAttribute('aria-label', 'Theme is ' + NAMES[mode] + '. Change theme');
    }
    var parts = document.querySelectorAll('[data-mc-theme-switch] button');
    for (var j = 0; j < parts.length; j++) {
      parts[j].setAttribute('aria-pressed', parts[j].getAttribute('data-mode') === mode ? 'true' : 'false');
    }
  }
  function announce() {
    sync();
    document.dispatchEvent(new CustomEvent('mc-themechange', { detail: { mode: api.mode, shown: shown(api.mode) } }));
  }
  function mount(scope) {
    var box = (scope || document).querySelectorAll('[data-mc-theme-switch]');
    for (var i = 0; i < box.length; i++) {
      var el = box[i];
      if (el.firstChild) continue;
      el.setAttribute('role', 'group');
      el.setAttribute('aria-label', 'Theme');
      MODES.forEach(function (mode) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = NAMES[mode];
        b.setAttribute('data-mode', mode);
        el.appendChild(b);
      });
    }
    sync();
  }

  api.get = function () { return api.mode; };
  api.shown = function () { return shown(api.mode); };
  api.set = function (mode) {
    if (MODES.indexOf(mode) < 0) return;
    api.mode = mode;
    paint(mode);
    write(mode);
    announce();
  };
  api.step = function () { api.set(MODES[(MODES.indexOf(api.mode) + 1) % MODES.length]); };
  api.reload = function () { api.mode = read(); paint(api.mode); announce(); };
  api.mount = mount;   // for controls added after the page loaded (a settings panel built by script)

  api.mode = read();
  paint(api.mode);

  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('[data-mc-theme-toggle]')) { api.step(); return; }
    var part = t.closest('[data-mc-theme-switch] button');
    if (part) api.set(part.getAttribute('data-mode'));
  });
  if (query) {
    var onOs = function () { if (api.mode === 'system') announce(); };
    if (query.addEventListener) query.addEventListener('change', onOs); else if (query.addListener) query.addListener(onOs);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { mount(); });
  } else {
    mount();
  }
})();
