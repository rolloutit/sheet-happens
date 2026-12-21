import { createRailwayContext, project } from "railway/iac";
import { describe, expect, it } from "vitest";

import program from "./railway";

// The IaC file only runs on `railway config apply`, so this is the one place that executes it
// before it reaches a live project. Each case builds the project definition the CLI would apply.
async function definitionFor(projectName: string | undefined) {
  return program(createRailwayContext({ projectName, environment: "production" }), project);
}

function appService(definition: Awaited<ReturnType<typeof definitionFor>>) {
  const resources = (definition.resources ?? []) as unknown as {
    name: string;
    config: Record<string, unknown>;
  }[];
  const app = resources.find((resource) => resource.name === "sheet-happens-next");
  if (!app) throw new Error("sheet-happens-next is missing from the definition");
  return JSON.parse(JSON.stringify(app)) as Record<string, unknown>;
}

describe(".railway/railway.ts", () => {
  it("declares only the app service and leaves variables to the dashboard", async () => {
    const definition = await definitionFor("sheet-happens-prod");
    expect(definition.name).toBe("sheet-happens-prod");
    expect(definition.resources).toHaveLength(1);
    expect(definition.variables).toEqual({ managed: false });
  });

  it("deploys main to prod with its limits and custom domain", async () => {
    const app = JSON.stringify(appService(await definitionFor("sheet-happens-prod")));
    expect(app).toContain('"branch":"main"');
    expect(app).toContain('"cpu":3');
    expect(app).toContain('"memoryBytes":3000000000');
    expect(app).toContain("team.rolloutit.net");
  });

  it("deploys develop to dev with its own limits and no custom domain", async () => {
    const app = JSON.stringify(appService(await definitionFor("sheet-happens-dev")));
    expect(app).toContain('"branch":"develop"');
    expect(app).toContain('"cpu":1');
    expect(app).toContain('"memoryBytes":2000000000');
    expect(app).not.toContain("team.rolloutit.net");
  });

  it.each(["sheet-happens-prod", "sheet-happens-dev", "my-fork"])(
    "keeps the migrations, health check and restart policy on %s",
    async (name) => {
      const app = JSON.stringify(appService(await definitionFor(name)));
      expect(app).toContain("pnpm db:migrate:deploy && pnpm railway:bootstrap-admin");
      expect(app).toContain("pnpm start");
      expect(app).toContain("/api/health");
      expect(app).toContain('"restartPolicyType":"ON_FAILURE"');
      expect(app).toContain('"restartPolicyMaxRetries":10');
    },
  );

  it("gives an unknown project the fork defaults: main, no limits, no domain", async () => {
    const app = JSON.stringify(appService(await definitionFor("my-fork")));
    expect(app).toContain('"branch":"main"');
    expect(app).not.toContain("limitOverride");
    expect(app).not.toContain("team.rolloutit.net");
  });

  it("does not treat an inherited object key as a stage", async () => {
    const app = JSON.stringify(appService(await definitionFor("constructor")));
    expect(app).toContain('"branch":"main"');
    expect(app).not.toContain("limitOverride");
  });

  it.each([undefined, ""])("refuses to build without a project name (%j)", async (name) => {
    await expect(definitionFor(name)).rejects.toThrow(/No Railway project name/);
  });
});
