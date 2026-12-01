import forms from '@tailwindcss/forms';

/** @type {import('tailwindcss').Config} */

// Moved verbatim out of the inline `tailwind.config` in index.html, which ran
// against the CDN build of Tailwind. Capacitor bundles web assets inside the
// APK so the app opens offline; a runtime CDN defeats that, and the app would
// render unstyled with no network.
export default {
  // `hover:` utilities stick after a tap in a WebView: touch leaves the element
  // in :hover until something else is touched, so a tapped button keeps its
  // hover background. This emits every hover: rule inside `@media (hover:
  // hover)`, so they apply on a pointer and never on the phone.
  future: { hoverOnlyWhenSupported: true },
  darkMode: 'class',
  content: [
    './index.html',
    './index.tsx',
    './App.tsx',
    './components/**/*.{ts,tsx}',
    './services/**/*.{ts,tsx}',
    './utils/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        background: '#FAFAF9',
        canvas: '#EFEFEC',
        surface: '#FAFAF9',
        'surface-container-lowest': '#F5F5F3',
        'surface-container-low': '#FFFFFF',
        'surface-container': '#FAFAF9',
        'surface-container-high': '#F0F0ED',
        'surface-container-highest': '#E4E4E0',
        'surface-bright': '#EAEAE7',
        'on-surface': '#0B0B0C',
        'on-background': '#0B0B0C',
        'on-surface-variant': '#71717A',
        secondary: '#71717A',
        'secondary-container': '#F0F0ED',
        'on-secondary': '#FFFFFF',
        outline: '#A1A1AA',
        'outline-variant': '#E4E4E0',
        hairline: '#EAEAE7',
        primary: '#0B0B0C',
        'primary-container': '#27272A',
        tertiary: '#6E56CF',
        'surface-dim': '#F5F5F3',
        'surface-variant': '#E4E4E0',
        'inverse-surface': '#0B0B0C',
        positive: '#1F8A4C',
        negative: '#DC2626',
        gold: '#E07B39',
        hero: '#0B0B0C',
      },
      fontFamily: {
        headline: ['Geist', 'Inter Variable', 'Inter', 'system-ui', 'sans-serif'],
        body: ['Geist', 'Inter Variable', 'Inter', 'system-ui', 'sans-serif'],
        label: ['Geist', 'Inter Variable', 'Inter', 'system-ui', 'sans-serif'],
        mono: ['Geist Mono', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      // Type scale from the mobile prototype. Tracking is baked in so a size
      // and its letter-spacing can never drift apart across screens.
      // Defaults (text-xs/sm/base…) stay available underneath.
      fontSize: {
        nav: ['9px', { lineHeight: '1', letterSpacing: '-0.01em' }],
        micro: ['10px', { lineHeight: '1.2' }],
        label: ['11px', { lineHeight: '1.3' }],
        caption: ['12px', { lineHeight: '1.4' }],
        body: ['13px', { lineHeight: '1.45' }],
        'body-lg': ['14px', { lineHeight: '1.45' }],
        title: ['16px', { lineHeight: '1.3' }],
        stat: ['20px', { lineHeight: '1.2', letterSpacing: '-0.02em' }],
        ring: ['22px', { lineHeight: '1', letterSpacing: '-0.02em' }],
        'num-sm': ['25px', { lineHeight: '1.1', letterSpacing: '-0.02em' }],
        num: ['31px', { lineHeight: '1.1', letterSpacing: '-0.02em' }],
        'num-lg': ['39px', { lineHeight: '1', letterSpacing: '-0.03em' }],
      },
      borderRadius: {
        DEFAULT: '0.25rem',
        lg: '0.5rem' /*  8 — chips, pills */,
        field: '10px' /* 10 — inputs, small buttons, icon boxes */,
        xl: '0.75rem' /* 12 — list rows, large buttons */,
        card: '14px',
        sheet: '20px',
        full: '9999px',
      },
      keyframes: {
        toastIn: {
          from: { opacity: '0', transform: 'translate(-50%, 8px)' },
          to: { opacity: '1', transform: 'translate(-50%, 0)' },
        },
        sheetIn: {
          from: { transform: 'translateY(100%)' },
          to: { transform: 'translateY(0)' },
        },
        scrimIn: { from: { opacity: '0' }, to: { opacity: '1' } },
      },
      animation: {
        'toast-in': 'toastIn .2s ease',
        'sheet-in': 'sheetIn .22s cubic-bezier(.32, .72, 0, 1)',
        'scrim-in': 'scrimIn .2s ease',
      },
    },
  },
  plugins: [
    // The CDN was loaded with ?plugins=forms, so keeping it preserves the
    // control resets the screens were styled against.
    forms,
  ],
};
