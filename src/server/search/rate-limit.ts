import { createMcpRateLimiter } from "@/src/server/mcp/rate-limit";

/** Per member, in memory: far above what typing with the palette's pause between requests makes. */
export const searchRateLimit = createMcpRateLimiter({ windowMs: 60_000, max: 120 });
