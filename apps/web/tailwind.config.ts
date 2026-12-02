import type { Config } from "tailwindcss";

export default {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        background: "var(--background)",
        foreground: "var(--foreground)",
        ink: {
          DEFAULT: "#161c24",
          secondary: "#454f5b",
          muted: "#637381",
        },
        paper: "#e9edf2",
        card: "#f7f8fa",
        raised: "#ffffff",
        mist: "#e4e8ee",
        gold: {
          DEFAULT: "#2f6fce",
          soft: "#e4ecf7",
          deep: "#1e4f9a",
        },
        pine: {
          DEFAULT: "#1f8a62",
          mid: "#176b4c",
          soft: "#e3f2eb",
        },
        coral: {
          DEFAULT: "#d64b32",
          soft: "#f8ece8",
        },
        sky: {
          DEFAULT: "#1a9aaf",
          soft: "#e5f4f6",
        },
        line: {
          DEFAULT: "#d5dbe3",
          strong: "#b8c0cc",
        },
        brand: {
          blue: "#2f6fce",
          green: "#1f8a62",
          orange: "#c48a00",
          red: "#d64b32",
          cyan: "#1a9aaf",
          teal: "#1a9aaf",
          forest: "#161c24",
          mint: "#e4e8ee",
          leaf: "#1f8a62",
          mid: "#1e4f9a",
          navy: "#163a72",
        },
      },
      backgroundImage: {
        "nx-primary": "linear-gradient(135deg, #2f6fce 0%, #1a9aaf 100%)",
        "nx-primary-soft":
          "linear-gradient(135deg, rgba(47,111,206,0.1) 0%, rgba(26,154,175,0.08) 100%)",
      },
      borderRadius: {
        sm: "0.5rem",
        md: "0.625rem",
        lg: "0.75rem",
        xl: "1rem",
        "2xl": "1rem",
        "3xl": "1.25rem",
      },
      fontFamily: {
        sans: ["var(--font-sans)", "Public Sans", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "Barlow", "var(--font-sans)", "system-ui", "sans-serif"],
      },
      boxShadow: {
        soft: "0 1px 2px rgba(22, 28, 36, 0.04), 0 8px 20px -8px rgba(22, 28, 36, 0.1)",
        sheet: "0 1px 2px rgba(22, 28, 36, 0.04), 0 8px 20px -8px rgba(22, 28, 36, 0.1)",
        lift: "0 2px 4px rgba(22, 28, 36, 0.05), 0 12px 28px -10px rgba(22, 28, 36, 0.14)",
        modal: "0 24px 64px -20px rgba(22, 28, 36, 0.35)",
        glow: "0 6px 14px rgba(47, 111, 206, 0.14)",
        rgb: "0 6px 14px rgba(26, 154, 175, 0.14)",
      },
      transitionTimingFunction: {
        jelly: "cubic-bezier(0.22, 1, 0.36, 1)",
        "jelly-out": "cubic-bezier(0.22, 1, 0.36, 1)",
        soft: "cubic-bezier(0.4, 0, 0.2, 1)",
        settle: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
      transitionDuration: {
        140: "140ms",
        220: "220ms",
        320: "320ms",
        575: "575ms",
        800: "800ms",
        1000: "1000ms",
        1150: "1150ms",
      },
      keyframes: {
        "nx-fade-up": {
          "0%": { opacity: "0", transform: "translate3d(0,10px,0)" },
          "100%": { opacity: "1", transform: "translate3d(0,0,0)" },
        },
        "nx-pulse-bar": {
          "0%": { transform: "translate3d(-120%,0,0)" },
          "100%": { transform: "translate3d(230%,0,0)" },
        },
      },
      animation: {
        "nx-fade-up": "nx-fade-up 320ms cubic-bezier(0.22, 1, 0.36, 1) both",
        "nx-pulse-bar": "nx-pulse-bar 1.15s cubic-bezier(0.22, 1, 0.36, 1) infinite",
      },
    },
  },
  plugins: [],
} satisfies Config;
