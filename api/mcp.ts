import { handleMcpRequest } from "../src/lib/mcp";

/**
 * MCP endpoint for Claude — see src/lib/mcp.ts. Read-only, needs two
 * Vercel env vars: CRENO_ICAL_URL (EcoleDirecte iCal link) and
 * CRENO_MCP_KEY (secret key, passed as ?key=... in the connector URL).
 */
export const config = { runtime: "edge" };

export default function handler(req: Request): Promise<Response> {
  return handleMcpRequest(
    req,
    { icalUrl: process.env.CRENO_ICAL_URL, key: process.env.CRENO_MCP_KEY },
    { fetch: (input, init) => fetch(input, init), now: () => new Date() },
  );
}
