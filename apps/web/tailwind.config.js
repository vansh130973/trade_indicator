/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bull: '#10b981',
        bear: '#ef4444',
        warn: '#f59e0b',
      },
    },
  },
  plugins: [],
};
