import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import {
  THEMES,
  THEME_SCRIPT,
  THEME_STORAGE_KEY,
} from "../src/lib/theme.ts";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const read = (path) => readFile(join(SRC, path), "utf8");
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

async function themeTokens() {
  const css = withoutComments(await read("app/themes.css"));
  const themes = new Map();
  for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const id = /\[data-theme="([a-z]+)"\]/.exec(selector)?.[1];
    themes.set(
      id,
      Object.fromEntries(
        [...body.matchAll(/--([a-z-]+):\s*([^;]+);/g)].map(
          ([, name, value]) => [name, value.trim()],
        ),
      ),
    );
  }
  return themes;
}

function rgb(value) {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  assert.ok(hex, `not a colour the test reads: ${value}`);
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
}

/** A soft background is see-through: what is read is its mix with the surface under it. */
const mix = (top, under, alpha) =>
  top.map((v, i) => v * alpha + under[i] * (1 - alpha));

function luminance(colour) {
  return colour
    .map((v) => v / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
}

function contrast(a, b) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const STATUS = ["accent", "success", "warning", "danger"];
const SOFT_ALPHAS = [0.1, 0.15];

test("every theme has every token, and its text is readable", async () => {
  const themes = await themeTokens();
  assert.deepEqual(
    [...themes.keys()].sort(),
    THEMES.map((theme) => theme.id).sort(),
    "themes.css and the picker list different themes",
  );
  const names = Object.keys(themes.get("light")).sort();
  const failing = [];

  for (const [id, tokens] of themes) {
    assert.deepEqual(Object.keys(tokens).sort(), names, `${id} tokens`);
    const c = Object.fromEntries(
      Object.entries(tokens).map(([name, value]) => [name, rgb(value)]),
    );
    const need = (what, fore, back, min) => {
      const ratio = contrast(fore, back);
      if (ratio < min) {
        failing.push(`${id}: ${what} ${ratio.toFixed(2)} < ${min}`);
      }
    };

    for (const on of ["background", "surface", "input"]) {
      need(`text on ${on}`, c.foreground, c[on], 7);
      need(`muted on ${on}`, c.muted, c[on], 4.5);
    }
    for (const on of ["background", "surface"]) {
      for (const status of STATUS) {
        need(`${status} on ${on}`, c[status], c[on], 4.5);
        for (const alpha of SOFT_ALPHAS) {
          const soft = mix(c[status], c[on], alpha);
          const where = `${status} at ${alpha} on ${on}`;
          need(`${status} text on ${where}`, c[status], soft, 4.5);
          need(`body text on ${where}`, c.foreground, soft, 7);
          need(`muted on ${where}`, c.muted, soft, 4.5);
        }
      }
    }
    need("label of the main button", c["on-fill"], c["accent-fill"], 4.5);
    need("label of the danger button", c["on-fill"], c["danger-fill"], 4.5);
  }

  assert.deepEqual(failing, []);
});

test("Tailwind names only tokens that the themes define", async () => {
  const tokens = Object.keys((await themeTokens()).get("light")).sort();
  const mapped = [
    ...(await read("app/globals.css")).matchAll(
      /--color-[a-z-]+:\s*var\(--([a-z-]+)\)/g,
    ),
  ].map(([, name]) => name);
  assert.deepEqual(mapped.sort(), tokens);
});

test("no page or component writes a colour of its own", async () => {
  const hardCoded = [
    /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/i,
    /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i,
    /\b(?:bg|text|border|ring|outline|fill|stroke|from|via|to|decoration|divide|accent|caret|shadow)(?:-[trblxy])?-(?:white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)\b/,
    // dark: follows the computer, not the chosen theme
    /\bdark:/,
  ];
  const softBackground = /\bbg-(?:accent|success|warning|danger)\/(\d+)/g;

  const files = [];
  for (const dir of ["app", "components"]) {
    for (const name of await readdir(join(SRC, dir), { recursive: true })) {
      const path = join(dir, name).replaceAll("\\", "/");
      if (/\.(tsx?|css)$/.test(path) && path !== "app/themes.css") {
        files.push(path);
      }
    }
  }
  assert.ok(files.includes("components/ui.tsx"), "the scan found no files");

  const found = [];
  for (const path of files) {
    const lines = (await read(path)).split("\n");
    lines.forEach((line, index) => {
      if (hardCoded.some((pattern) => pattern.test(line))) {
        found.push(`${path}:${index + 1} ${line.trim()}`);
      }
      for (const [name, percent] of line.matchAll(softBackground)) {
        const alpha = Number(percent) / 100;
        if (alpha < SOFT_ALPHAS[0] || alpha > SOFT_ALPHAS[1]) {
          found.push(`${path}:${index + 1} ${name} is outside 10 to 15%`);
        }
      }
    });
  }
  assert.deepEqual(found, []);
});

/** Runs the script exactly as the page inlines it, against a browser made of plain objects. */
function openPage({ osDark = false, stored = {}, storageBlocked = false } = {}) {
  const attributes = {};
  const saved = { ...stored };
  const blocked = () => {
    throw new Error("storage is blocked");
  };
  let osChanged = () => {};
  const media = {
    matches: osDark,
    addEventListener: (_type, listener) => {
      osChanged = listener;
    },
  };
  const window = {
    matchMedia: () => media,
    localStorage: storageBlocked
      ? { getItem: blocked, setItem: blocked }
      : {
          getItem: (key) => saved[key] ?? null,
          setItem: (key, value) => {
            saved[key] = value;
          },
        },
    document: {
      documentElement: {
        setAttribute: (name, value) => {
          attributes[name] = value;
        },
      },
    },
  };
  runInNewContext(THEME_SCRIPT, { window });
  return {
    saved,
    theme: window.rationTheme,
    shown: () => attributes["data-theme"],
    setOsDark: (dark) => {
      media.matches = dark;
      osChanged();
    },
  };
}

test("System is the default and follows the OS, Black and Light at first", () => {
  const page = openPage({ osDark: true });
  assert.equal(page.theme.choice(), "system");
  assert.equal(page.shown(), "black");
  page.setOsDark(false);
  assert.equal(page.shown(), "light");
});

test("System uses the dark theme and the light theme picked last", () => {
  const page = openPage({ osDark: true });
  page.theme.choose("warm");
  assert.equal(page.shown(), "warm");
  page.theme.choose("graphite");
  page.theme.choose("system");
  assert.equal(page.shown(), "graphite");
  page.setOsDark(false);
  assert.equal(page.shown(), "warm");
});

test("the choice is there again after a reload", () => {
  const first = openPage();
  first.theme.choose("dim");
  const reloaded = openPage({ osDark: true, stored: first.saved });
  assert.equal(reloaded.theme.choice(), "dim");
  assert.equal(reloaded.shown(), "dim");
});

test("a fixed theme stays when the OS changes", () => {
  const page = openPage();
  page.theme.choose("graphite");
  page.setOsDark(true);
  page.setOsDark(false);
  assert.equal(page.shown(), "graphite");
});

test("an unknown stored value falls back to System", () => {
  const page = openPage({ stored: { [THEME_STORAGE_KEY]: "neon" } });
  assert.equal(page.theme.choice(), "system");
  assert.equal(page.shown(), "light");
});

test("themes can still be picked when storage is blocked", () => {
  const page = openPage({ storageBlocked: true, osDark: true });
  assert.equal(page.shown(), "black");
  page.theme.choose("warm");
  assert.equal(page.shown(), "warm");
});
