import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  external: [
    "@orbit/sim-view",
    "react",
    "react-dom",
    "@radix-ui/react-tooltip",
    "lucide-react",
  ],
});
