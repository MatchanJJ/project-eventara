import { tmpdir } from "node:os";
import { join } from "node:path";

export const sessionCachePath = (runId: string) => join(tmpdir(), `eventara-contract-sessions-${runId}.json`);
