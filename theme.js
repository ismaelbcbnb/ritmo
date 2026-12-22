'use strict';

/**
 * Aplica o tema antes da primeira pintura para evitar piscadas:
 * 1. usa a preferência salva pelo botão;
 * 2. sem preferência salva, segue o sistema operacional.
 */
(() => {
  const STORAGE_KEY = 'ritmo-theme';
  let stored = null;

  try {
    stored = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    stored = null;
  }

  const systemPrefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;

  const theme = stored === 'dark' || stored === 'light' ? stored : systemPrefersDark ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#101713' : '#F4F1E9');
})();
