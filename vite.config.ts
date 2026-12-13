import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// Preloads the two fonts used above the fold (body + headings). The files are
// hashed, so the <link> tags are generated from the final bundle at build time.
const preloadCriticalFonts = (): Plugin => ({
  name: "preload-critical-fonts",
  transformIndexHtml: {
    order: "post",
    handler(_html, ctx) {
      const files = Object.keys(ctx.bundle ?? {}).filter(f =>
        /(lato-latin-400-normal|playfair-display-latin-700-normal)-.*\.woff2$/.test(f));
      return files.map(f => ({
        tag: "link",
        attrs: { rel: "preload", as: "font", type: "font/woff2", href: `/${f}`, crossorigin: "" },
        injectTo: "head" as const,
      }));
    },
  },
});

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  plugins: [react(), preloadCriticalFonts(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    cssCodeSplit: true,
    // Avoids Vite injecting an inline polyfill <script> into index.html,
    // which would be blocked by the hash-based CSP (no 'unsafe-inline').
    modulePreload: { polyfill: false },
    target: "es2020",

    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ["react", "react-dom", "react-router-dom"],
          ui: ["@radix-ui/react-dialog", "@radix-ui/react-select", "@radix-ui/react-toast", "@radix-ui/react-tooltip"],
          supabase: ["@supabase/supabase-js"],
          query: ["@tanstack/react-query"],
        },
      },
    },
  },
}));
