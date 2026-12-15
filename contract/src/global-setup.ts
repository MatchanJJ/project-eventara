import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { TestProject } from "vitest/node";
import { sessionCachePath } from "./session-cache.ts";

declare module "vitest" {
  export interface ProvidedContext {
    runId: string;
  }
}

/** One id per run, so test files can share sessions (see session.ts). */
export default function setup(project: TestProject) {
  const runId = randomUUID();
  project.provide("runId", runId);
  return () => rmSync(sessionCachePath(runId), { force: true });
}
