/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        base: '#0B0B0E',
        surface: '#15151B',
        'surface-raised': '#1D1D25',
        border: '#2A2A34',
        muted: '#8B8B96',
        ink: '#F2F2F5',
        violet: {
          DEFAULT: '#6C5CE7',
          soft: '#8B7CF0',
          dim: '#4C3FB0',
        },
        teal: {
          DEFAULT: '#33D6A6',
          soft: '#5FE3BB',
        },
        coral: '#FF6B6B',
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'sans-serif'],
        body: ['"Inter"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      keyframes: {
        scanline: {
          '0%': { transform: 'translateY(-4%)' },
          '50%': { transform: 'translateY(104%)' },
          '100%': { transform: 'translateY(-4%)' },
        },
        pulseGlow: {
          '0%, 100%': { opacity: '0.55' },
          '50%': { opacity: '1' },
        },
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(12px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
      },
      animation: {
        scanline: 'scanline 3.2s ease-in-out infinite',
        pulseGlow: 'pulseGlow 2.4s ease-in-out infinite',
        fadeUp: 'fadeUp 0.6s ease-out both',
      },
    },
  },
  plugins: [],
};
