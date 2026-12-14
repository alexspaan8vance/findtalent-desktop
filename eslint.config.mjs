import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Desktop wrapper + its build scripts are plain CommonJS run by Electron/Node
  // (not bundled by Next), so require() is the correct import style there.
  {
    files: ["desktop/**/*.js", "scripts/*.js"],
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Electron build output.
    "dist-desktop/**",
  ]),
]);

export default eslintConfig;
