import type { Course } from "./types";
import { checkIcsUrl } from "./icsProxyGuard";
import { parseIcalSchedule } from "./importIcal";
import { coursesOn, TERM_START, weekLetterFor } from "./recurrence";
import { buildDaySlots, passingLabel, type DaySlot } from "./schedule";
import { findNextCourse, relativeDayLabel } from "./nextCourse";
import { addDays, fromISODate, minutesToDuration, mondayOf, timeToMinutes, toISODate } from "./date";

/**
 * Créno's MCP server (Model Context Protocol, "Streamable HTTP" transport,
 * stateless JSON responses) — lets Claude read the student's timetable.
 *
 * Read-only on purpose: Créno keeps everything in the browser's
 * localStorage, so the only data a server can see is the EcoleDirecte iCal
 * feed. Its URL lives in the CRENO_ICAL_URL env var (never in the code —
 * the repo is public), and every request must carry CRENO_MCP_KEY, either
 * as `?key=...` (what a claude.ai custom connector URL can hold) or as an
 * `Authorization: Bearer ...` header. Without that key, anyone who found
 * the URL could see where the student is at every hour of the day.
 *
 * Kept free of any Vercel-specific API so it runs (and is tested) as a
 * plain Request -> Response function; api/mcp.ts only wires in the env.
 */

export interface McpEnv {
  icalUrl?: string;
  key?: string;
}

export interface McpDeps {
  fetch: typeof fetch;
  /** Current instant (real time); converted to Paris wall-clock internally. */
  now: () => Date;
}

const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "creno", title: "Créno", version: "1.0.0" };
const UPSTREAM_TIMEOUT_MS = 10_000;

const INSTRUCTIONS =
  "Créno est l'emploi du temps d'un élève de collège, synchronisé depuis EcoleDirecte (iCal). " +
  "Les heures sont en heure de Paris. « Heure de trou » = créneau libre d'au moins 30 min entre deux cours. " +
  "Les devoirs et les cours ajoutés à la main dans l'appli ne sont pas visibles ici (ils restent dans le navigateur).";

const DATE_PARAM = {
  type: "string",
  description:
    "Jour voulu : « aujourd'hui », « demain », ou une date au format AAAA-MM-JJ. Par défaut : aujourd'hui.",
};

const TOOLS = [
  {
    name: "emploi_du_temps",
    title: "Emploi du temps du jour",
    description:
      "Liste les cours d'une journée dans l'ordre, avec les heures de trou, la pause déjeuner et les intercours entre eux.",
    inputSchema: { type: "object", properties: { date: DATE_PARAM }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "semaine",
    title: "Emploi du temps de la semaine",
    description: "Les cours du lundi au vendredi de la semaine qui contient la date donnée (A ou B indiqué).",
    inputSchema: { type: "object", properties: { date: DATE_PARAM }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "prochain_cours",
    title: "Prochain cours",
    description: "Le prochain cours à venir à partir de maintenant (dans les 14 jours), et dans combien de temps il commence.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "heures_de_trou",
    title: "Heures de trou",
    description: "Uniquement les créneaux libres (heures de trou et pause déjeuner) d'une journée.",
    inputSchema: { type: "object", properties: { date: DATE_PARAM }, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, authorization, mcp-protocol-version, mcp-session-id",
  "access-control-allow-methods": "POST, OPTIONS",
};

// --- HTTP entry point ---------------------------------------------------

export async function handleMcpRequest(req: Request, env: McpEnv, deps: McpDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

  if (!env.key) {
    return httpJson(500, { error: "MCP non configuré : la variable CRENO_MCP_KEY manque sur Vercel." });
  }
  if (!isAuthorized(req, env.key)) {
    return httpJson(401, { error: "Clé manquante ou invalide." });
  }

  // Stateless server: no server-initiated stream to open with GET.
  if (req.method !== "POST") {
    return new Response(null, { status: 405, headers: { ...CORS, allow: "POST, OPTIONS" } });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return httpJson(400, rpcError(null, -32700, "JSON invalide."));
  }

  const messages = Array.isArray(body) ? body : [body];
  const responses: unknown[] = [];
  for (const msg of messages) {
    const res = await handleRpc(msg, env, deps);
    if (res) responses.push(res);
  }

  // Only notifications / responses from the client -> nothing to answer.
  if (responses.length === 0) return new Response(null, { status: 202, headers: CORS });
  return httpJson(200, Array.isArray(body) ? responses : responses[0]);
}

function isAuthorized(req: Request, key: string): boolean {
  const fromQuery = new URL(req.url).searchParams.get("key");
  const auth = req.headers.get("authorization");
  const fromHeader = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  const given = fromQuery ?? fromHeader;
  return given !== null && safeEqual(given, key);
}

/** Length-then-every-char comparison, so response time doesn't leak how much of the key matched. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// --- JSON-RPC -----------------------------------------------------------

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

async function handleRpc(raw: unknown, env: McpEnv, deps: McpDeps): Promise<unknown | null> {
  if (!raw || typeof raw !== "object") return rpcError(null, -32600, "Requête invalide.");
  const msg = raw as RpcMessage;
  const isNotification = msg.id === undefined;

  // A client response or notification (e.g. notifications/initialized): acknowledge silently.
  if (isNotification || typeof msg.method !== "string") return null;
  const id = msg.id ?? null;

  switch (msg.method) {
    case "initialize": {
      const requested = msg.params?.protocolVersion;
      const protocolVersion =
        typeof requested === "string" && SUPPORTED_PROTOCOLS.includes(requested)
          ? requested
          : SUPPORTED_PROTOCOLS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      if (typeof name !== "string" || !TOOLS.some((t) => t.name === name)) {
        return rpcError(id, -32602, `Outil inconnu : ${String(name)}`);
      }
      try {
        const text = await callTool(name, args, env, deps);
        return rpcResult(id, { content: [{ type: "text", text }] });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Erreur inconnue.";
        return rpcResult(id, { content: [{ type: "text", text: message }], isError: true });
      }
    }
    default:
      return rpcError(id, -32601, `Méthode non supportée : ${msg.method}`);
  }
}

// --- Tools --------------------------------------------------------------

async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: McpEnv,
  deps: McpDeps,
): Promise<string> {
  const now = parisWallClock(deps.now());
  const courses = await loadCourses(env, deps);

  switch (name) {
    case "emploi_du_temps": {
      const day = resolveDate(args.date, now);
      return formatDay(day, courses, { onlyFree: false });
    }
    case "heures_de_trou": {
      const day = resolveDate(args.date, now);
      return formatDay(day, courses, { onlyFree: true });
    }
    case "semaine": {
      const monday = mondayOf(resolveDate(args.date, now));
      const days = [0, 1, 2, 3, 4].map((i) => addDays(monday, i));
      const letter = weekLetterFor(monday, TERM_START);
      const header = `Semaine ${letter} — du ${longDate(days[0])} au ${longDate(days[4])}`;
      const blocks = days.map((d) => {
        const list = coursesOn(courses, d, TERM_START);
        const lines = list.length === 0 ? ["  (pas de cours)"] : list.map((c) => `  ${courseLine(c)}`);
        return [capitalize(longDate(d)), ...lines].join("\n");
      });
      return [header, ...blocks].join("\n\n");
    }
    case "prochain_cours": {
      const next = findNextCourse(courses, now, TERM_START);
      if (!next) return "Aucun cours prévu dans les 14 prochains jours.";
      const when = relativeDayLabel(next.date, now);
      const start = new Date(next.date);
      const [h, m] = next.course.startTime.split(":").map(Number);
      start.setHours(h, m, 0, 0);
      const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
      return `${courseLine(next.course)}\n${when} — commence dans ${minutesToDuration(minutes)}.`;
    }
  }
  throw new Error(`Outil inconnu : ${name}`);
}

async function loadCourses(env: McpEnv, deps: McpDeps): Promise<Course[]> {
  const check = checkIcsUrl(env.icalUrl ?? null);
  if (!env.icalUrl || !check.ok) {
    throw new Error(
      "Lien iCal non configuré : ajoute CRENO_ICAL_URL (ton lien EcoleDirecte) dans les variables d'environnement Vercel.",
    );
  }

  let res: Response;
  try {
    res = await deps.fetch(env.icalUrl, {
      headers: { accept: "text/calendar, text/plain, */*" },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      redirect: "follow",
    });
  } catch {
    throw new Error("Impossible de contacter EcoleDirecte (hors ligne ou trop long à répondre).");
  }
  if (!res.ok) throw new Error(`EcoleDirecte a répondu avec une erreur (${res.status}).`);

  return parseIcalSchedule(await res.text()).courses;
}

function formatDay(day: Date, courses: Course[], opts: { onlyFree: boolean }): string {
  const list = coursesOn(courses, day, TERM_START);
  const title = `${capitalize(longDate(day))} (semaine ${weekLetterFor(day, TERM_START)})`;
  if (list.length === 0) return `${title}\nPas de cours ce jour-là.`;

  // Cancelled classes stay listed (crossed out in the app) but don't block
  // their slot — same rule as the app's "en cours" / "prochain cours".
  const active = list.filter((c) => c.status !== "annule");
  const slots = buildDaySlots(active.length > 0 ? active : list);

  if (opts.onlyFree) {
    const free = slots.filter((s) => s.kind === "free" || s.kind === "lunch");
    if (free.length === 0) return `${title}\nAucune heure de trou : journée pleine.`;
    return [title, ...free.map(slotLine)].join("\n");
  }

  const cancelled = list.filter((c) => c.status === "annule");
  const lines = [title, ...slots.map(slotLine)];
  if (cancelled.length > 0 && active.length > 0) {
    lines.push("", "Annulés :", ...cancelled.map((c) => courseLine(c)));
  }
  return lines.join("\n");
}

function slotLine(slot: DaySlot): string {
  if (slot.kind === "course") return courseLine(slot.course);
  const range = `${slot.startTime}–${slot.endTime}`;
  const len = minutesToDuration(timeToMinutes(slot.endTime) - timeToMinutes(slot.startTime));
  if (slot.kind === "lunch") return `${range} · Pause déjeuner (${len})`;
  if (slot.kind === "free") return `${range} · Heure de trou (${len})`;
  return `${range} · ${passingLabel(slot.startTime, slot.endTime)}`;
}

function courseLine(c: Course): string {
  const parts = [`${c.startTime}–${c.endTime}`, c.subject];
  if (c.room) parts.push(`salle ${c.room}`);
  if (c.teacher) parts.push(c.teacher);
  let line = parts.join(" · ");
  if (c.status === "annule") line += " (ANNULÉ)";
  if (c.note) line += ` — ${c.note.replace(/\s*\n\s*/g, " / ")}`;
  return line;
}

// --- Dates --------------------------------------------------------------

/**
 * Serverless runtimes run in UTC, but every Créno helper reads local
 * getters (getHours, getDate...). Rebuilding the Paris wall-clock time as a
 * "local" Date makes those helpers see Paris time, whatever the server's
 * own time zone is.
 */
export function parisWallClock(instant: Date): Date {
  const parts = new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return new Date(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
}

function resolveDate(raw: unknown, now: Date): Date {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (raw === undefined || raw === null || raw === "") return today;
  if (typeof raw !== "string") throw new Error("Le paramètre « date » doit être un texte.");

  const v = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[’']/g, "");
  if (v === "aujourdhui" || v === "today") return today;
  if (v === "demain" || v === "tomorrow") return addDays(today, 1);
  if (v === "hier" || v === "yesterday") return addDays(today, -1);
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = fromISODate(v);
    if (toISODate(d) === v) return d;
  }
  throw new Error(`Date non comprise : « ${raw} ». Utilise « aujourd'hui », « demain » ou AAAA-MM-JJ.`);
}

function longDate(d: Date): string {
  return new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" }).format(d);
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// --- Helpers ------------------------------------------------------------

function rpcResult(id: string | number | null, result: unknown) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id: string | number | null, code: number, message: string) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function httpJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}
