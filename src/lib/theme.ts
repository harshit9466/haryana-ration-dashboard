export const THEMES = [
  { id: "black", name: "Black (OLED)", kind: "dark" },
  { id: "graphite", name: "Graphite", kind: "dark" },
  { id: "light", name: "Light", kind: "light" },
  { id: "dim", name: "Dim light", kind: "light" },
  { id: "warm", name: "Warm light", kind: "light" },
] as const;

export type ThemeChoice = (typeof THEMES)[number]["id"] | "system";

/** The dark and light themes "System" uses until others are picked. */
export const THEME_DEFAULTS = { dark: "black", light: "light" } as const;

export const THEME_STORAGE_KEY = "ration.theme";

export type ThemeController = {
  choice(): ThemeChoice;
  choose(choice: ThemeChoice): void;
  apply(): void;
  subscribe(listener: () => void): () => void;
};

declare global {
  interface Window {
    rationTheme?: ThemeController;
  }
}

/**
 * Puts the chosen theme on <html> and keeps it there. The layout inlines this function's source into <head> so it
 * runs before first paint: the body must not use any import or module-level name, only its parameters.
 */
export function startTheme(
  win: Window,
  themes: readonly { id: string; kind: string }[],
  defaults: Record<string, string>,
  key: string,
): void {
  const media = win.matchMedia("(prefers-color-scheme: dark)");
  const listeners = new Set<() => void>();

  function read(name: string) {
    try {
      return win.localStorage.getItem(name);
    } catch {
      return null;
    }
  }

  function write(name: string, value: string) {
    try {
      win.localStorage.setItem(name, value);
    } catch {
      // no storage: the choice lasts until the reload
    }
  }

  function find(id: string | null) {
    return themes.find((theme) => theme.id === id);
  }

  function lastPicked(kind: string) {
    const last = find(read(key + "." + kind));
    return last && last.kind === kind ? last.id : defaults[kind];
  }

  let choice = find(read(key))?.id ?? "system";

  function apply() {
    const shown = choice === "system" ? lastPicked(media.matches ? "dark" : "light") : choice;
    win.document.documentElement.setAttribute("data-theme", shown);
  }

  function update() {
    apply();
    listeners.forEach((listener) => listener());
  }

  win.rationTheme = {
    choice: () => choice as ThemeChoice,
    choose(next) {
      const picked = find(next);
      choice = picked ? picked.id : "system";
      write(key, choice);
      if (picked) {
        write(key + "." + picked.kind, picked.id);
      }
      update();
    },
    apply,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  media.addEventListener("change", update);
  apply();
}

export const THEME_SCRIPT = `(${startTheme.toString()})(window,${JSON.stringify(THEMES)},${JSON.stringify(
  THEME_DEFAULTS,
)},${JSON.stringify(THEME_STORAGE_KEY)})`;
