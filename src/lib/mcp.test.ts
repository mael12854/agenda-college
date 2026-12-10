// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { handleMcpRequest, parisWallClock, type McpDeps, type McpEnv } from "./mcp";

const KEY = "secret-test-key";
const ICAL_URL = "https://api.ecoledirecte.com/v3/ical/abc.ics";

function vevent(date: string, start: string, end: string, summary: string, extra = ""): string {
  return (
    "BEGIN:VEVENT\r\n" +
    `DTSTART;TZID=Europe/Paris:${date}T${start}00\r\n` +
    `DTEND;TZID=Europe/Paris:${date}T${end}00\r\n` +
    `SUMMARY:${summary}\r\n` +
    extra +
    "END:VEVENT\r\n"
  );
}

// Jeudi 10 décembre 2026 + vendredi 11.
const ICS =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" +
  vevent("20261210", "0830", "0930", "Mathématiques", "LOCATION:Salle 214\r\n") +
  vevent("20261210", "0935", "1030", "Français") +
  vevent("20261210", "1130", "1230", "Histoire-Géo") +
  vevent("20261210", "1400", "1500", "Anglais", "STATUS:CANCELLED\r\n") +
  vevent("20261210", "1500", "1600", "SVT") +
  vevent("20261211", "0900", "1000", "Musique") +
  "END:VCALENDAR\r\n";

// 08:00 à Paris (07:00 UTC, heure d'hiver).
const NOW = new Date("2026-12-10T07:00:00Z");

function setup(env: Partial<McpEnv> = {}) {
  const fetchSpy = vi.fn(async () => new Response(ICS, { status: 200 }));
  const deps: McpDeps = { fetch: fetchSpy as unknown as typeof fetch, now: () => NOW };
  const fullEnv: McpEnv = { icalUrl: ICAL_URL, key: KEY, ...env };
  return { fetchSpy, deps, env: fullEnv };
}

function post(body: unknown, auth: "query" | "header" | "none" | "wrong" = "query"): Request {
  const url = new URL("https://creno.example/api/mcp");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth === "query") url.searchParams.set("key", KEY);
  if (auth === "wrong") url.searchParams.set("key", "nope");
  if (auth === "header") headers.authorization = `Bearer ${KEY}`;
  return new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
}

async function callTool(name: string, args: Record<string, unknown> = {}) {
  const { deps, env } = setup();
  const res = await handleMcpRequest(
    post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    env,
    deps,
  );
  const json = await res.json();
  return json.result as { content: { text: string }[]; isError?: boolean };
}

describe("MCP — auth", () => {
  it("refuses a request without the key, before fetching anything", async () => {
    const { deps, env, fetchSpy } = setup();
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "none"), env, deps);
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses a wrong key", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong"), env, deps);
    expect(res.status).toBe(401);
  });

  it("accepts the key as a Bearer header too", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "header"), env, deps);
    expect(res.status).toBe(200);
  });

  it("fails closed when CRENO_MCP_KEY isn't configured", async () => {
    const { deps, env } = setup({ key: undefined });
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), env, deps);
    expect(res.status).toBe(500);
  });
});

describe("MCP — protocol", () => {
  it("answers initialize with the requested protocol version and tools capability", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(
      post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }),
      env,
      deps,
    );
    const json = await res.json();
    expect(json.result.protocolVersion).toBe("2025-03-26");
    expect(json.result.capabilities.tools).toBeDefined();
    expect(json.result.serverInfo.name).toBe("creno");
  });

  it("acknowledges notifications with 202 and no body", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", method: "notifications/initialized" }), env, deps);
    expect(res.status).toBe(202);
  });

  it("lists the four read-only tools", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }), env, deps);
    const names = (await res.json()).result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(["emploi_du_temps", "semaine", "prochain_cours", "heures_de_trou"]);
  });

  it("rejects GET (stateless server, no stream)", async () => {
    const { deps, env } = setup();
    const res = await handleMcpRequest(new Request(`https://creno.example/api/mcp?key=${KEY}`), env, deps);
    expect(res.status).toBe(405);
  });
});

describe("MCP — tools", () => {
  it("converts UTC to Paris wall-clock time", () => {
    const d = parisWallClock(NOW);
    expect([d.getDate(), d.getHours(), d.getMinutes()]).toEqual([10, 8, 0]);
  });

  it("emploi_du_temps shows courses, gaps, lunch, and cancelled classes apart", async () => {
    const { content, isError } = await callTool("emploi_du_temps");
    const text = content[0].text;
    expect(isError).toBeUndefined();
    expect(text).toContain("Jeudi 10 décembre");
    expect(text).toContain("08:30–09:30 · Mathématiques · Salle 214");
    expect(text).toContain("09:30–09:35 · Intercours");
    expect(text).toContain("10:30–11:30 · Heure de trou (1 h)");
    expect(text).toContain("12:30–15:00 · Pause déjeuner");
    expect(text).toContain("14:00–15:00 · Anglais (ANNULÉ)");
  });

  it("heures_de_trou only returns free slots", async () => {
    const text = (await callTool("heures_de_trou")).content[0].text;
    expect(text).toContain("Heure de trou");
    expect(text).not.toContain("Mathématiques");
    expect(text).not.toContain("Intercours");
  });

  it("understands « demain »", async () => {
    const text = (await callTool("emploi_du_temps", { date: "demain" })).content[0].text;
    expect(text).toContain("Vendredi 11 décembre");
    expect(text).toContain("Musique");
  });

  it("prochain_cours returns the next class and the time left", async () => {
    const text = (await callTool("prochain_cours")).content[0].text;
    expect(text).toContain("Mathématiques");
    expect(text).toContain("Aujourd'hui — commence dans 30 min");
  });

  it("semaine lists Monday to Friday", async () => {
    const text = (await callTool("semaine")).content[0].text;
    expect(text).toContain("Lundi 7 décembre");
    expect(text).toContain("Vendredi 11 décembre");
    expect(text).toContain("(pas de cours)");
  });

  it("returns a tool error (not a crash) for a bad date", async () => {
    const res = await callTool("emploi_du_temps", { date: "le 32 machin" });
    expect(res.isError).toBe(true);
  });

  it("returns a tool error when the iCal link isn't configured", async () => {
    const { deps, env, fetchSpy } = setup({ icalUrl: undefined });
    const res = await handleMcpRequest(
      post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "prochain_cours", arguments: {} } }),
      env,
      deps,
    );
    const json = await res.json();
    expect(json.result.isError).toBe(true);
    expect(json.result.content[0].text).toContain("CRENO_ICAL_URL");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
