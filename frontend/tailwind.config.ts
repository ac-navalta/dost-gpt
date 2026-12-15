import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-sans)", "system-ui", "-apple-system", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      colors: {
        // Official DOST-SEI Logo Palette: Cyan #00ACEB, Torch Gold #D4A53D, Ink #000000, White #FFFFFF
        dost: {
          50: "#E8F8FE",
          100: "#CBEFFA",
          200: "#9CE0F7",
          400: "#33BDF0",
          500: "#00ACEB",
          600: "#0090C7",
          700: "#00729E",
          800: "#00587A",
          900: "#003B54",
        },
        sei: {
          50: "#FCF7EB",
          100: "#F6E9C8",
          200: "#EAD091",
          400: "#DFB85E",
          500: "#D4A53D",
          600: "#B58724",
          700: "#8A6414",
        },
      },
    },
  },
  plugins: [],
};

export default config;
