import { useEffect, useState } from "react";

/*
 * Light ("paper") is the notebook's own look; dark is the same notebook at
 * night. The choice is kept in localStorage and applied to <html> before the
 * first render (main.tsx), so pages never flash the other theme.
 */

export type Theme = "light" | "dark";

const STORAGE_KEY = "theme";
const THEME_COLORS: Record<Theme, string> = { light: "#EDEFEA", dark: "#121826" };

export const readTheme = (): Theme => {
  try {
    return localStorage.getItem(STORAGE_KEY) === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
};

export const applyTheme = (theme: Theme): void => {
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
};

/** The current theme and a toggle; the choice is applied and remembered. */
export const useTheme = () => {
  const [theme, setTheme] = useState<Theme>(readTheme);
  useEffect(() => {
    applyTheme(theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Private mode: the theme still applies for this visit.
    }
  }, [theme]);
  return { theme, toggleTheme: () => setTheme((t) => (t === "dark" ? "light" : "dark")) };
};
