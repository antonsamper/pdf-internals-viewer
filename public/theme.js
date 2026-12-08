// Shared by the workspace and static articles; run before styles to avoid a flash.
// Also applies the home page's saved pause before its animations start.
(() => {
  const key = 'pdf-internals-theme';
  const root = document.documentElement;
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const valid = (value) => ['light', 'dark', 'system'].includes(value);
  let preference = 'system';
  try {
    const saved = localStorage.getItem(key);
    if (valid(saved)) preference = saved;
  } catch {
    /* Appearance still works when browser storage is unavailable. */
  }

  function apply() {
    const dark = preference === 'dark' || (preference === 'system' && system.matches);
    root.classList.toggle('dark', dark);
    root.style.colorScheme = dark ? 'dark' : 'light';
    root.dataset.themePreference = preference;
  }
  apply();
  system.addEventListener('change', apply);
  document.addEventListener('DOMContentLoaded', apply);
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-theme-control]')) return;
    preference = root.classList.contains('dark') ? 'light' : 'dark';
    try {
      localStorage.setItem(key, preference);
    } catch {
      /* Keep the in-memory choice. */
    }
    apply();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== key && event.key !== null) return;
    preference = valid(event.newValue) ? event.newValue : 'system';
    apply();
  });

  // The home page's pause button. It's handled here rather than in React so it works before the app
  // hydrates; the button's component reads `data-home-motion` back for its pressed state.
  const motionKey = 'pdf-internals-home-motion';
  let paused = false;
  try {
    paused = localStorage.getItem(motionKey) === 'paused';
  } catch {
    /* Pausing still works for this page when browser storage is unavailable. */
  }

  function applyMotion() {
    if (paused) root.dataset.homeMotion = 'paused';
    else delete root.dataset.homeMotion;
    for (const control of document.querySelectorAll('[data-home-motion-control]')) {
      control.setAttribute('aria-pressed', String(paused));
    }
  }
  applyMotion();
  document.addEventListener('DOMContentLoaded', applyMotion);
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-home-motion-control]')) return;
    paused = !paused;
    try {
      if (paused) localStorage.setItem(motionKey, 'paused');
      else localStorage.removeItem(motionKey);
    } catch {
      /* Keep the in-memory choice. */
    }
    applyMotion();
  });
  window.addEventListener('storage', (event) => {
    if (event.storageArea !== localStorage || (event.key !== motionKey && event.key !== null)) return;
    paused = event.newValue === 'paused';
    applyMotion();
  });
})();
