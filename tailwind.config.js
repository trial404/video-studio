/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  theme: {
    extend: {
      colors: {
        studio: {
          bg: "#0B0C0F",
          panel: "#13151A",
          border: "#1E222B",
          marigold: "#FFA526",
          live: "#38BDF8",
          vo: "#A78BFA",
          music: "#34D399",
          ref: "#F43F5E",
        },
      },
      fontFamily: {
        sans: ["Inter", "SF Pro Display", "Avenir Next", "system-ui", "sans-serif"],
        mono: ["SF Mono", "JetBrains Mono", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
};
