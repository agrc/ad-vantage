// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { createServer, loadConfigFromFile, resolveConfig, type ConfigEnv, type Plugin } from "vite";
import { getContentScriptsForBuild } from "./content-scripts";

const MA1_HOST_MATCH = "https://vantage-ma1.utah.gov/*";
const CONTENT_SCRIPTS = [
  {
    matches: [
      "https://vantage.utah.gov/*",
      "https://vantage.access.utah.gov/*",
    ],
  },
];

afterEach(() => {
  vi.unstubAllEnvs();
});

async function resolveExtensionConfig(
  env: ConfigEnv,
  fixturePlugin?: Plugin,
) {
  const loaded = await loadConfigFromFile(env);
  if (!loaded) {
    throw new Error("Vite configuration could not be loaded.");
  }

  return resolveConfig(
    {
      ...loaded.config,
      configFile: false,
      build: { ...loaded.config.build, emptyOutDir: false },
      plugins: [fixturePlugin, ...(loaded.config.plugins ?? [])],
    },
    env.command,
    env.mode,
  );
}

describe("ServiceNow build configuration", () => {
  it("serves a complete development worker that forwards extension requests to HTTP", async () => {
    vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "https://worker-fixture.example");
    vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "worker-fixture-client");
    const directory = await mkdtemp(join(tmpdir(), "ad-vantage-worker-"));
    try {
      const server = await createServer({
        mode: "development",
        cacheDir: join(directory, "cache"),
        server: { middlewareMode: true },
        build: { outDir: join(directory, "dist") },
      });
      try {
        const result = await server.environments.client.transformRequest(
          "/@crx/client-worker",
        );
        expect(result).not.toBeNull();
        expect(result?.code).not.toContain("__LIVE_RELOAD__");
        const forwardSource = result?.code.match(
          /async function sendToServer\(req\) \{[\s\S]*?\n\}/,
        )?.[0];
        if (!forwardSource) {
          throw new Error("Development request forwarding function is missing.");
        }

        for (const pathname of [
          "/src/popup/index.html",
          "//not-the-server.example/popup.html",
        ]) {
          let forwardedUrl: URL | undefined;
          const fetch = vi.fn(async (input: string) => {
            forwardedUrl = new URL(input);
            return new Response("fixture-popup");
          });
          const response: Response = await runInNewContext(
            `${forwardSource}; sendToServer(request)`,
            {
              URL,
              Headers,
              Response,
              fetch,
              request: new Request(
                `chrome-extension://fixture${pathname}?mode=dev`,
              ),
            },
          );
          expect(fetch).toHaveBeenCalledOnce();
          expect(forwardedUrl?.origin).toBe(
            `http://localhost:${server.config.server.port}`,
          );
          expect(forwardedUrl?.pathname).toBe(pathname);
          expect(forwardedUrl?.searchParams.get("mode")).toBe("dev");
          expect(await response.text()).toBe("fixture-popup");
        }
      } finally {
        await server.close();
      }
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  it("uses values loaded by an earlier config hook for both app and manifest", async () => {
    vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "invalid-before-secrets-load");
    vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "");
    const config = await resolveExtensionConfig(
      { command: "serve", mode: "development" },
      {
        name: "secret-manager-fixture",
        enforce: "pre",
        async config() {
          await Promise.resolve();
          vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "https://secret-fixture.example");
          vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "  secret-fixture-client  ");
        },
      },
    );

    expect(config.plugins.some((plugin) => plugin.name === "ugrc:google-secrets"))
      .toBe(true);
    expect(config.define).toMatchObject({
      "import.meta.env.VITE_SERVICE_NOW_BASE_URL":
        JSON.stringify("https://secret-fixture.example"),
      "import.meta.env.VITE_SERVICE_NOW_CLIENT_ID":
        JSON.stringify("secret-fixture-client"),
    });
    expect(config.plugins.find((plugin) => plugin.name === "crx:optionsProvider")?.api)
      .toMatchObject({
        crx: {
          options: {
            manifest: {
              host_permissions: ["https://secret-fixture.example/*"],
            },
          },
        },
      });
  });

  it.each([
    { command: "build", mode: "production" },
    { command: "build", mode: "pre-release" },
    { command: "build", mode: "development" },
    { command: "serve", mode: "production", isPreview: true },
  ] satisfies ConfigEnv[])("does not fetch secrets for $command in $mode (preview: $isPreview)", async (env) => {
    vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "https://build-fixture.example");
    vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "build-fixture-client");
    const config = await resolveExtensionConfig(env);

    expect(config.plugins.some((plugin) => plugin.name === "ugrc:google-secrets"))
      .toBe(false);
    expect(config.define).toMatchObject({
      "import.meta.env.VITE_SERVICE_NOW_CLIENT_ID":
        JSON.stringify("build-fixture-client"),
    });
  });

  it("propagates secret loading failures instead of using local values", async () => {
    vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "https://local-fixture.example");
    vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "local-fixture-client");

    await expect(resolveExtensionConfig(
      { command: "serve", mode: "development" },
      {
        name: "secret-manager-failure-fixture",
        enforce: "pre",
        config() {
          throw new Error("Secret Manager access denied");
        },
      },
    )).rejects.toThrow("Secret Manager access denied");
  });

  it("still rejects invalid ServiceNow origins after config hooks run", async () => {
    vi.stubEnv("VITE_SERVICE_NOW_BASE_URL", "http://invalid-fixture.example");
    vi.stubEnv("VITE_SERVICE_NOW_CLIENT_ID", "fixture-client");

    await expect(resolveExtensionConfig(
      { command: "build", mode: "production" },
    )).rejects.toThrow("must be an HTTPS origin");
  });
});

describe("build content script hosts", () => {
  it("includes the MA1 host in development and pre-release builds", () => {
    for (const buildTarget of ["development", "pre-release"] as const) {
      const matches = getContentScriptsForBuild(
        CONTENT_SCRIPTS,
        buildTarget,
      ).flatMap((contentScript) => contentScript.matches);

      expect(matches).toContain(MA1_HOST_MATCH);
    }
  });

  it("excludes the MA1 host from production builds", () => {
    const matches = getContentScriptsForBuild(
      CONTENT_SCRIPTS,
      "production",
    ).flatMap((contentScript) => contentScript.matches);

    expect(matches).not.toContain(MA1_HOST_MATCH);
  });
});
