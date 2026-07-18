import { defineConfig } from "vite";

// ponytail: relative base so it works on any GitHub Pages subpath without hardcoding the repo name
export default defineConfig({
  base: "./",
  worker: { format: "es" },
  optimizeDeps: {
    // replicad-opencascadejs ships a big emscripten bundle; let Vite serve it as-is
    exclude: ["replicad-opencascadejs"],
  },
});
