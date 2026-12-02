import { definePreset } from '@primeuix/themes';
import Aura from '@primeuix/themes/aura';

const surface = {
    0: '#ffffff', 50: '#f6f7f8', 100: '#eceef0', 200: '#dfe2e6',
    300: '#c8cdd3', 400: '#8e959e', 500: '#686f78', 600: '#4a5058',
    700: '#32363d', 800: '#23262b', 900: '#181a1e', 950: '#111215',
};

export default definePreset(Aura, {
    semantic: {
        primary: {
            50: '{emerald.50}', 100: '{emerald.100}', 200: '{emerald.200}',
            300: '{emerald.300}', 400: '{emerald.400}', 500: '{emerald.500}',
            600: '{emerald.600}', 700: '{emerald.700}', 800: '{emerald.800}',
            900: '{emerald.900}', 950: '{emerald.950}',
        },
        colorScheme: {
            light: {
                surface,
                primary: { color: '{primary.700}', inverseColor: '#ffffff', hoverColor: '{primary.800}', activeColor: '{primary.900}' },
                highlight: { background: '{primary.50}', focusBackground: '{primary.100}', color: '{primary.700}', focusColor: '{primary.800}' },
            },
            dark: {
                surface,
                primary: { color: '{emerald.400}', inverseColor: '#052e16', hoverColor: '{emerald.300}', activeColor: '{emerald.500}' },
                highlight: { background: 'color-mix(in srgb, {emerald.500} 14%, transparent)', focusBackground: 'color-mix(in srgb, {emerald.500} 22%, transparent)', color: '{emerald.400}', focusColor: '{emerald.300}' },
            },
        },
    },
});
