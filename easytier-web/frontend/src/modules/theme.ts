// Console theme mode: light / dark / system, persisted in localStorage and
// applied by toggling the `app-dark` class PrimeVue and Tailwind key on.

export type ThemeMode = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'console-theme-mode';

const media = window.matchMedia('(prefers-color-scheme: dark)');

export function storedThemeMode(): ThemeMode {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'dark';
}

export function syncCurrentThemeMode(mode: ThemeMode = storedThemeMode()) {
    const dark = mode === 'dark' || (mode === 'system' && media.matches);
    document.documentElement.classList.toggle('app-dark', dark);
}

export function applyThemeMode(mode: ThemeMode, persist = true) {
    if (persist) {
        localStorage.setItem(STORAGE_KEY, mode);
    }
    syncCurrentThemeMode(mode);
}

export function setThemeMode(mode: ThemeMode) {
    applyThemeMode(mode, true);
}

export const THEME_CYCLE: ReadonlyArray<{ mode: ThemeMode; icon: string }> = [
    { mode: 'dark', icon: 'pi pi-moon' },
    { mode: 'light', icon: 'pi pi-sun' },
    { mode: 'system', icon: 'pi pi-desktop' },
];

export function nextThemeMode(current: ThemeMode): ThemeMode {
    const index = THEME_CYCLE.findIndex(entry => entry.mode === current);
    return THEME_CYCLE[(index + 1) % THEME_CYCLE.length].mode;
}

export function themeModeIcon(mode: ThemeMode): string {
    return THEME_CYCLE.find(entry => entry.mode === mode)?.icon ?? 'pi pi-moon';
}

export function initThemeMode() {
    syncCurrentThemeMode();
    media.addEventListener('change', () => {
        if (storedThemeMode() === 'system') {
            syncCurrentThemeMode('system');
        }
    });
}
