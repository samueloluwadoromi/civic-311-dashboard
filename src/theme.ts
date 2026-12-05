import { settings } from './config.ts';

export type Theme = 'light' | 'dark';

const device = matchMedia('(prefers-color-scheme: dark)');
const deviceTheme = (): Theme => (device.matches ? 'dark' : 'light');

/** Storage can be blocked. Then the choice only lasts until the page closes. */
function readChoice(): string | null {
  try {
    return localStorage.getItem(settings.themeKey);
  } catch {
    return null;
  }
}

/**
 * Keeps the theme in step with the device or with the reader's choice.
 *
 * index.html already sets it before the page is drawn, by the same rule. styles.css does the rest.
 */
export function setUpTheme(button: HTMLButtonElement, onChange: (theme: Theme) => void): void {
  const root = document.documentElement;
  const label = button.querySelector('span');
  const current = (): Theme => (root.dataset.theme === 'dark' ? 'dark' : 'light');
  const apply = (theme: Theme) => {
    const isNew = theme !== current();
    root.dataset.theme = theme;
    if (label) label.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode';
    if (isNew) onChange(theme);
  };
  const follow = () => {
    const choice = readChoice();
    apply(choice === 'light' || choice === 'dark' ? choice : deviceTheme());
  };

  button.addEventListener('click', () => {
    const theme = current() === 'dark' ? 'light' : 'dark';
    try {
      // Choosing what the device uses means following it again.
      if (theme === deviceTheme()) localStorage.removeItem(settings.themeKey);
      else localStorage.setItem(settings.themeKey, theme);
    } catch {
      // Blocked, see above.
    }
    apply(theme);
  });
  device.addEventListener('change', follow);
  // Changed in another tab, or on another city's page before going back to this one.
  addEventListener('storage', follow);
  addEventListener('pageshow', ({ persisted }) => {
    if (persisted) follow();
  });
  apply(current());
  button.hidden = false;
}
