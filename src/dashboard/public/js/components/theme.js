// Dark is the default. The saved choice wins; until the person picks one, the system preference decides. js/boot.js has already
// set the attribute before the first paint, so this only keeps it in step afterwards.

import { state } from '../state.js';

const light = window.matchMedia('(prefers-color-scheme: light)');

export function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function resolveTheme() {
  return state.get('theme') ?? (light.matches ? 'light' : 'dark');
}

function apply() {
  document.documentElement.setAttribute('data-theme', resolveTheme());
}

export function initTheme() {
  apply();
  state.subscribe('theme', apply);
  light.addEventListener('change', apply);
}

/** Switches between dark and light, saves the choice, and returns the theme now in use. */
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  state.set('theme', next);
  return next;
}
