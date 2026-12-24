/** @type {import('tailwindcss').Config} */
export default {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: { gain: "#10B981", loss: "#EF4444", amber: "#F59E0B" },
    },
  },
  plugins: [],
};
