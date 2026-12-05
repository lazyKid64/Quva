// Server-only: the Altana backend's settings for the web app's routes. Its files live under the repo root, and the
// web app runs from apps/web, so relative paths are resolved from the root. The root .env is read on every request,
// so a session granted with a new key shows up without restarting the server.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { keyFromEnv, loadAltanaEnv } from "altana";

export function altanaEnv() {
  const root = resolve(process.cwd(), "../..");
  const env = { ...process.env, ...parseEnv(readFileSync(resolve(root, ".env"), "utf8")) };
  const cfg = loadAltanaEnv(env);
  return {
    ...cfg,
    sessionFile: resolve(root, cfg.sessionFile),
    policyFile: resolve(root, cfg.policyFile),
    stateFile: resolve(root, cfg.stateFile),
    key: (name: string) => keyFromEnv(name, env),
  };
}
