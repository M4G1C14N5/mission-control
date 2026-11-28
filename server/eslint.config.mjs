import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const eslintConfig = [
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    files: ["*.js", "scripts/*.ts", "test/*.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  { ignores: ["src/lib/mission-service.js", "src/lib/chat/adapters.js", "src/lib/chat/relay.js"] },
];

export default eslintConfig;
