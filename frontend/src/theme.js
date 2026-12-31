import { useSyncExternalStore } from "react";

// Two themes, black and white. The active one lives on <html data-theme="…">,
// set before first paint by the inline script in index.html, so every colour
// comes from the tokens in styles/tokens.css.
const STORE_KEY = "ledgerlend-theme";
const listeners = new Set();

export const getTheme = () => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

export function setTheme(next) {
  const root = document.documentElement;
  // Swap every colour at once: hover fades would otherwise leave buttons in the
  // old theme's colours for a moment. Reading a style applies the change.
  root.classList.add("theme-switching");
  root.dataset.theme = next;
  getComputedStyle(root).color; // eslint-disable-line no-unused-expressions
  setTimeout(() => root.classList.remove("theme-switching"), 50);
  try {
    localStorage.setItem(STORE_KEY, next);
  } catch { /* private mode: the choice lasts for this page only */ }
  listeners.forEach((notify) => notify());
}

export const toggleTheme = () => setTheme(getTheme() === "dark" ? "light" : "dark");

export function subscribeTheme(notify) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export const useTheme = () => useSyncExternalStore(subscribeTheme, getTheme);

// Resolved token value, for the places CSS variables cannot reach (the chart
// canvas and the wallet kit's own dialog).
export const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
