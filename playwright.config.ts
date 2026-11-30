import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";
import Database from "better-sqlite3";

const dbDirectory = mkdtempSync(join(tmpdir(), "mnotes-e2e-"));
const fixturePort = Number(process.env.MNOTES_TEST_PORT || 31650);
const fixtureUrl = "http://127.0.0.1:" + fixturePort;
const streamUrl = "http://127.0.0.1:" + (fixturePort + 1);
const responseUrl = "http://127.0.0.1:" + (fixturePort + 2);
const env = {
  LLM_BASE_URL: fixtureUrl + "/v1",
  LLM_API_KEY: "mnotes-test-key",
  LLM_MODEL: "mnotes-test-model",
  LLM_TIMEOUT_MS: "3000",
};
const streamDbPath = join(dbDirectory, "stream.sqlite");
const legacy = new Database(streamDbPath);
legacy.exec("CREATE TABLE settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
legacy.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run("activeModel", JSON.stringify("env"));
legacy.close();

export default defineConfig({
  testDir: "./tests",
  outputDir: process.env.MNOTES_TEST_PORT ? ".mnotes/playwright-" + fixturePort : undefined,
  timeout: 45_000,
  workers: 1,
  use: {
    baseURL: streamUrl,
    channel: "chrome",
    viewport: { width: 1440, height: 950 },
    trace: "retain-on-failure",
  },
  webServer: [
    { command: "node tests/chat-completions-fixture.mjs", url: fixtureUrl + "/health",
      env: { MNOTES_FIXTURE_PORT: String(fixturePort) } },
    { command: "npm run start -- --port " + (fixturePort + 1), url: streamUrl + "/api/notes",
      env: { ...env, LLM_RESPONSE_MODE: "stream", MNOTES_DB_PATH: streamDbPath } },
    { command: "npm run start -- --port " + (fixturePort + 2), url: responseUrl + "/api/notes",
      env: { ...env, LLM_RESPONSE_MODE: "response", MNOTES_DB_PATH: join(dbDirectory, "response.sqlite") } },
  ],
});
