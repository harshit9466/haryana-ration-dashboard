"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { THEMES, type ThemeChoice } from "@/lib/theme";

function subscribe(onChange: () => void) {
  return window.rationTheme?.subscribe(onChange) ?? (() => {});
}

function currentChoice(): ThemeChoice {
  return window.rationTheme?.choice() ?? "system";
}

function serverChoice(): ThemeChoice {
  return "system";
}

export function ThemePicker() {
  const choice = useSyncExternalStore(subscribe, currentChoice, serverChoice);

  // In development React can drop attributes it did not render from <html>; put the theme back.
  useLayoutEffect(() => {
    window.rationTheme?.apply();
  }, []);

  return (
    <select
      aria-label="Theme"
      value={choice}
      onChange={(e) =>
        window.rationTheme?.choose(e.target.value as ThemeChoice)
      }
      className="ml-auto rounded-md border border-input-border bg-input px-2 py-1 text-xs"
    >
      <option value="system">System</option>
      {THEMES.map((theme) => (
        <option key={theme.id} value={theme.id}>
          {theme.name}
        </option>
      ))}
    </select>
  );
}
