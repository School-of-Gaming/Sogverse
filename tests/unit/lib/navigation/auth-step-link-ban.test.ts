import { ESLint, Linter } from "eslint";
import { describe, expect, it } from "vitest";

import { sogverseRules } from "../../../../eslint.config.mjs";
import { AUTH_STEP_PAGES } from "@/lib/navigation/auth-steps";

/**
 * The ban on an auth step's path written as a string. Its list is read out of
 * the navigation module's source, and a rule that reads nothing passes
 * everything while reading as a rule that holds, so every step's path goes
 * through it, with a line that must pass beside them, and the repo's own config
 * is checked to switch it on where it applies.
 */

const linter = new Linter();

const config: Linter.Config = {
  languageOptions: {
    ecmaVersion: "latest",
    sourceType: "module",
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
  plugins: { sogverse: sogverseRules },
  rules: { "sogverse/auth-step-link": ["error", { paths: Object.values(AUTH_STEP_PAGES) }] },
};

const violations = (code: string): number => linter.verify(code, config).length;

describe("the auth-step link ban", () => {
  it.each(Object.values(AUTH_STEP_PAGES))("reports %s written by hand", (path) => {
    expect(violations(`const a = "${path}";`)).toBe(1);
    expect(violations(`const a = "${path}/";`)).toBe(1);
    expect(violations(`const a = <Link href="${path}">Sign in</Link>;`)).toBe(1);
    expect(violations(`const a = "${path}?redirect=" + target;`)).toBe(1);
    expect(violations(`const a = \`${path}?redirect=\${target}\`;`)).toBe(1);
    expect(violations(`const a = \`\${origin}${path}\`;`)).toBe(1);
  });

  it("passes the helpers, the page constants, other pages and prose naming a step", () => {
    expect(
      violations(
        [
          'const a = <Link href={authStepHref("login", null)}>Sign in</Link>;',
          "const b = AUTH_STEP_PAGES.register;",
          'const c = "/login-help";',
          'const d = "/registered";',
          'const e = "/parent/unlocked";',
          'const f = "Sent back to /login with an error";',
          'const g = "/";',
        ].join("\n"),
      ),
    ).toBe(0);
  });

  it("is an error across src/, off in exactly the two files that write the paths", async () => {
    const eslint = new ESLint();
    const severity = async (file: string): Promise<unknown> => {
      const resolved: Linter.Config = await eslint.calculateConfigForFile(file);
      const setting = resolved.rules?.["sogverse/auth-step-link"];
      return Array.isArray(setting) ? setting[0] : setting;
    };

    expect(await severity("src/components/x.tsx")).toBe(2);
    expect(await severity("src/lib/navigation/x.ts")).toBe(2);
    expect(await severity("src/lib/navigation/auth-steps.ts")).toBe(0);
    expect(await severity("src/i18n/pathnames.ts")).toBe(0);
  });
});
