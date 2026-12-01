import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        ink: "#16130f",
        paper: "#f3eee6",
        card: "#fffdf8",
        gold: "#8d6a32",
        pine: "#1e3d36",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "sans-serif"],
        display: ["var(--font-display)", "serif"],
      },
      boxShadow: {
        sheet: "0 24px 60px -36px rgba(22, 19, 15, 0.45)",
      },
    },
  },
  plugins: [],
} satisfies Config;
