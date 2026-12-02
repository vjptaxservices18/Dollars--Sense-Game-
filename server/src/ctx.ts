// Minimal standalone Ctx for running the game's own action handlers
// outside the Muse space runtime. The game's actions only ever call
// ctx.db(...) and ctx.invalidateQueries(), so the rest of the space
// context is inert here.

import type { Ctx } from "@hatch/space-sdk";
import { db } from "./db";

export function makeCtx(): Ctx {
  return {
    slug: "dollars-sense-the-game-app",
    invocationId: crypto.randomUUID(),
    spaceDir: "",
    db: () => db,
    invalidateQueries: () => undefined,
    emit: () => undefined,
  } as unknown as Ctx;
}
