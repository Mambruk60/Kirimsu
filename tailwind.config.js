/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        sage: {
          50: "#f2f8ff", 100: "#e2f0ff", 200: "#bcd9ff", 300: "#8dbdf5",
          400: "#5ba3f0", 500: "#3d8be8", 600: "#2073d8", 700: "#1a61bb",
          800: "#174f96", 900: "#143f76", 950: "#0d2c55",
        },
        clay: {
          50: "#fbf7f1", 100: "#f5ecdd", 200: "#ead8bc", 300: "#ddbe93",
          400: "#cda06c", 500: "#bd8750", 600: "#a16d42", 700: "#825637",
          800: "#6b4731", 900: "#593c2b", 950: "#2f1e15",
        },
        cream: "#f6faff",
        ink: "#223140",
      },
      fontFamily: {
        sans: ["ui-sans-system", "system-ui", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
      },
      boxShadow: {
        soft: "0 8px 30px rgba(31, 99, 190, 0.10)",
        lift: "0 14px 40px rgba(31, 99, 190, 0.16)",
      },
    },
  },
  plugins: [],
};
