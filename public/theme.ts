// The host page's two themes, the same as effectbot's site: Nuit (dark, the default) and Rose (light). The tokens are in
// tokens.css; index.html's inline script sets Rose before the first paint, this keeps the switch and the page in step.
// The watch room never reads it: it is always Nuit.

export type Theme = "nuit" | "rose";

/** localStorage key. The same name as effectbot's, though the two sites can't see each other's storage. */
export const THEME_KEY = "theme";

/** Anything but "rose" is Nuit: the default, and what a blocked or empty storage gives. */
export const themeOf = (stored: string | null): Theme => (stored === "rose" ? "rose" : "nuit");

export const otherTheme = (theme: Theme): Theme => (theme === "rose" ? "nuit" : "rose");

export function readTheme(storage: Pick<Storage, "getItem">): Theme {
  try {
    return themeOf(storage.getItem(THEME_KEY));
  } catch {
    return "nuit";
  }
}

/** Nuit is the default, so it is stored as nothing. */
export function storeTheme(storage: Pick<Storage, "setItem" | "removeItem">, theme: Theme) {
  try {
    if (theme === "rose") storage.setItem(THEME_KEY, "rose");
    else storage.removeItem(THEME_KEY);
  } catch {
    // not remembered; still applied for this visit
  }
}

/** Matches --bg in tokens.css so mobile browser bars and standalone PWA status bars match the active theme. */
const THEME_COLORS: Readonly<Record<Theme, string>> = { nuit: "#0d0d0c", rose: "#f5f0e8" };

export function applyTheme(root: HTMLElement, theme: Theme) {
  if (theme === "rose") root.dataset.theme = "rose";
  else delete root.dataset.theme;
  root.ownerDocument?.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
}

/** Wires the top bar's button, which names the theme it leads to. `onChange` runs after the page changed theme (the timeline redraws). */
export function initThemeToggle(button: HTMLButtonElement, root: HTMLElement, storage: Storage, onChange: () => void) {
  const show = (theme: Theme) => {
    applyTheme(root, theme);
    const name = theme === "rose" ? "Dark theme" : "Light theme";
    button.setAttribute("aria-label", name);
    button.title = `${name} (${theme === "rose" ? "Nuit" : "Rose"})`;
    const word = button.querySelector(".word");
    if (word) word.textContent = name;
  };
  show(readTheme(storage));
  button.addEventListener("click", () => {
    const next = otherTheme(themeOf(root.dataset.theme ?? null));
    storeTheme(storage, next);
    show(next);
    onChange();
  });
}
