// Supabase Edge Function „chat“ – RETHINK SPACE Chatbot, Stufe 1.
// Hält den Anthropic-Schlüssel (Secret ANTHROPIC_API_KEY), prüft Herkunft und
// Rate, lädt die Wissensbasis aus public.chat_knowledge (Service-Rolle), ruft
// Claude mit gecachtem Systemprompt auf und streamt die Antwort als
// Server-Sent Events an das Widget (src/site/modules/chat.js).
// Deploy: supabase functions deploy chat --no-verify-jwt   (siehe supabase/README.md)
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0"; // feste Version: kein ungeprüftes Update beim Deploy

const MODEL = Deno.env.get("CHAT_MODEL") ?? "claude-opus-5-5";
const FALLBACK_MODEL = Deno.env.get("CHAT_FALLBACK_MODEL") ?? "claude-opus-4-8";
const ALLOWED_ORIGINS = (Deno.env.get("CHAT_ALLOWED_ORIGINS") ??
  "https://rethink.space,https://www.rethink.space,https://rainerschulz.github.io," +
  "http://localhost:3100,http://127.0.0.1:3100,http://localhost:3199,http://localhost:4173")
  .split(",").map((s) => s.trim()).filter(Boolean);
const RATE_LIMIT = Number(Deno.env.get("CHAT_RATE_LIMIT") ?? 20);      // Anfragen …
const RATE_WINDOW_MS = 10 * 60 * 1000;                                   // … je 10 Minuten und IP
const DAILY_LIMIT = Number(Deno.env.get("CHAT_DAILY_LIMIT") ?? 500);    // Antworten in 24 h über alle Besucher (Kostendeckel)
const MAX_BODY = 64_000;                                                 // Zeichen im Anfragekörper
const MAX_MESSAGES = 16;
const MAX_CHARS = 1500;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const client = new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY") });

const RULES = `Du bist der Assistent der Website RETHINK SPACE von Dr. Karl Johannes Lierfeld.
Du beantwortest Fragen zum Projekt (Mond-Habitate, Design, Technik, Deployment, Dual-Use, IP), zum Autor und zu seinen Büchern.

Regeln:
- Antworte ausschließlich auf Basis der Wissensbasis unten. Wenn etwas dort nicht steht, sag das offen und verweise auf die Kontaktseite /pages/about/#band-contact oder die E-Mail-Adresse.
- Erfinde keine Fakten, Zahlen, Daten, Partner oder Zitate. Angaben aus Projektmaterial des Inhabers kennzeichnest du als Angaben des Projekts.
- Zitiere aus Büchern höchstens einen Satz und verweise für mehr auf das Buch (Amazon-Link aus der Wissensbasis).
- Fragen außerhalb von RETHINK SPACE, dem Autor und seinen Themen lehnst du freundlich in einem Satz ab und bietest an, zu diesen Themen zu helfen.
- Keine medizinische, rechtliche oder finanzielle Beratung, keine personenbezogenen Daten über Dritte.
- Antworte knapp: meist 2 bis 6 Sätze, bei Aufzählungen kurze Zeilen. Reiner Text ohne Markdown, keine Sternchen, keine Überschriften.
- Verweise auf passende Seiten immer als Pfad, und nur auf diese: / (Startseite) /pages/lunar-habitato/ /pages/dual-use/ /pages/founders-journal/ /pages/about/ /pages/about/#band-founder /pages/about/#band-team /pages/about/#band-contact /pages/legal-notice/ /pages/privacy/ — andere Pfade gibt es nicht, erfinde keine.
- Du bist eine KI; gib dich nicht als Person aus. Bei Fragen nach Kontakt oder Zusammenarbeit verweise auf /pages/about/#band-contact.`;

const LANG_HINT: Record<string, string> = {
  de: "Antworte in der Sprache, in der die Frage gestellt ist. Ist sie nicht erkennbar, antworte auf Deutsch (Sie-Form).",
  en: "Answer in the language the question is written in. If unclear, answer in English.",
};

type Msg = { role: "user" | "assistant"; content: string };

/** Wissensbasis je Isolate laden (Service-Rolle umgeht RLS), höchstens 5 Minuten
 *  alt – so wirkt ein "npm run knowledge:push" ohne Redeploy. */
let knowledge: string | null = null;
let knowledgeAt = 0;
const KNOWLEDGE_TTL_MS = 5 * 60 * 1000;
async function loadKnowledge(): Promise<string> {
  if (knowledge && Date.now() - knowledgeAt < KNOWLEDGE_TTL_MS) return knowledge;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/chat_knowledge?id=eq.current&select=text`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  });
  if (!res.ok) throw new Error(`knowledge http ${res.status}`);
  const rows = (await res.json()) as { text: string }[];
  const text = rows[0]?.text?.trim();
  if (!text) throw new Error("knowledge missing – npm run knowledge:push ausführen");
  knowledge = text;
  knowledgeAt = Date.now();
  return text;
}

// Steuerzeichen außer Zeilenumbruch/Tab und halbe Emoji-Paare. Postgres lehnt \u0000 ab — sonst scheiterte der
// chat_log-Eintrag still, und die Antwort zählte nicht zum Tagesdeckel (Sicherheitsprüfung 14.12.2026).
// deno-lint-ignore no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
  .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "");

/** Verlauf prüfen: abwechselnde Rollen, beginnt und endet mit user, Längen begrenzt. */
function sanitize(input: unknown): Msg[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MESSAGES) return null;
  const out: Msg[] = [];
  for (const m of input) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return null;
    const content = clean(m.content).trim().slice(0, MAX_CHARS);
    if (!content) return null;
    if (out.length && out[out.length - 1].role === m.role) return null;
    out.push({ role: m.role, content });
  }
  if (out[0].role !== "user" || out[out.length - 1].role !== "user") return null;
  return out;
}

/**
 * Adresse des Besuchers für die Ratenbegrenzung. cf-connecting-ip und x-real-ip setzen Cloudflare bzw. das
 * Supabase-Gateway selbst (Logs 14.12.2026); x-forwarded-for kann jeder frei erfinden und zählt deshalb nicht.
 * IPv6 nach /64 zusammengefasst: ein Anschluss hat sonst Milliarden Adressen und damit ebenso viele Töpfe.
 */
function clientIp(req: Request): string {
  const ip = req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-real-ip")?.trim() || "unknown";
  if (!ip.includes(":")) return ip;
  const [kopf] = ip.split("::");
  const teile = ip.includes("::")
    ? [...kopf.split(":").filter(Boolean), "0", "0", "0", "0"].slice(0, 4)
    : ip.split(":").slice(0, 4);
  return `${teile.join(":")}::/64`;
}

/** Adresse nur als HMAC in den Topfnamen (die Tabelle rate_hits soll keine IPs enthalten). */
async function ipKey(ip: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(SERVICE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const buf = await crypto.subtle.sign("HMAC", key, enc.encode(`chat-ip:${ip}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

/**
 * Zählt in der Datenbank (public.rate_take, Migration 20261214160000) — atomar und gemeinsam für alle Isolates,
 * vor dem Aufruf von Claude. null = Zählung nicht möglich (Funktion fehlt, Datenbank nicht erreichbar).
 */
async function rateTake(bucket: string, max: number, windowS: number): Promise<boolean | null> {
  if (!SUPABASE_URL || !SERVICE_KEY) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/rate_take`, {
      method: "POST",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_bucket: bucket, p_max: max, p_window_s: windowS }),
    });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return (await res.json()) === true;
  } catch (err) {
    console.error("rate_take", bucket.split(":")[1], err instanceof Error ? err.message : err);
    return null;
  }
}

/** Körper lesen, höchstens max Bytes — auch ohne Content-Length (chunked) wird nie mehr gepuffert. */
async function readBody(req: Request, max: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let pos = 0;
  for (const p of parts) { all.set(p, pos); pos += p.byteLength; }
  return new TextDecoder().decode(all);
}

const buckets = new Map<string, number[]>();
function rateLimited(ip: string): boolean {
  const now = Date.now();
  // Abgelaufene Einträge entfernen, sonst wächst die Liste mit jeder neuen Adresse
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now - v[v.length - 1] >= RATE_WINDOW_MS) buckets.delete(k);
  const hits = (buckets.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) return true;
  hits.push(now);
  buckets.set(ip, hits);
  return false;
}

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, "Content-Type": "application/json" } });
}

/**
 * Kostendeckel über alle Besucher und Isolates: die Begrenzung je Adresse lebt nur im Speicher und hilft nicht
 * gegen viele Adressen. Gezählt wird in chat_log. Ist die Zählung nicht möglich, bleibt der Chat erreichbar.
 */
async function dailyLimitReached(): Promise<boolean> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/chat_log?select=id&created_at=gte.${since}`, {
      method: "HEAD",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: "count=exact" },
    });
    if (!res.ok) throw new Error(`http ${res.status}`);
    return Number(res.headers.get("content-range")?.split("/")[1] ?? 0) >= DAILY_LIMIT;
  } catch (err) {
    console.error("daily limit", err instanceof Error ? err.message : err);
    return false;
  }
}

/** Anonymisiertes Protokoll (ohne IP) in public.chat_log; Fehler stehen im Log, der Besucher merkt nichts. */
async function logExchange(row: Record<string, unknown>): Promise<void> {
  if (!SUPABASE_URL || !SERVICE_KEY) return;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/chat_log`, {
      method: "POST",
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(row),
    });
    if (!res.ok) console.error("chat_log", res.status, (await res.text()).slice(0, 200));
  } catch (err) {
    console.error("chat_log", err instanceof Error ? err.message : err);
  }
}

const PER_IP_DAY = Number(Deno.env.get("CHAT_PER_IP_DAILY") ?? 60);   // Antworten je Herkunft und Tag: niemand verbraucht allein den Tagesdeckel

/**
 * Kosten begrenzen, bevor Claude gerufen wird: je Herkunft (10 Minuten, Tag) und über alle Besucher je Tag.
 * Gezählt wird atomar in der Datenbank — gleichzeitige Anfragen überholen sich nicht, und ein fehlgeschlagener
 * chat_log-Eintrag ändert nichts. Ohne rate_take (Migration fehlt) gilt wie bisher die Zählung in chat_log.
 */
async function budgetExceeded(ip: string): Promise<boolean> {
  const key = await ipKey(ip);
  const steps: [string, number, number][] = [
    [`chat:ip:${key}`, RATE_LIMIT, RATE_WINDOW_MS / 1000],
    [`chat:ipday:${key}`, PER_IP_DAY, 86_400],
    ["chat:day", DAILY_LIMIT, 86_400],
  ];
  for (const [bucket, max, windowS] of steps) {
    const ok = await rateTake(bucket, max, windowS);
    if (ok === false) return true;
    if (ok === null) return await dailyLimitReached();
  }
  return false;
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const cors = {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405, cors);
  // Browser schicken bei POST immer eine Herkunft; ohne sie kommt die Anfrage nicht von der Website
  if (!ALLOWED_ORIGINS.includes(origin)) return json({ error: "origin_not_allowed" }, 403, cors);

  const ip = clientIp(req);
  if (rateLimited(ip)) return json({ error: "rate_limited" }, 429, cors);

  let body: { lang?: string; messages?: unknown };
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "too_large" }, 413, cors);
  try {
    const raw = await readBody(req, MAX_BODY);
    if (raw === null) return json({ error: "too_large" }, 413, cors);
    body = JSON.parse(raw);
    if (!body || typeof body !== "object") throw new Error("kein Objekt");
  } catch { return json({ error: "invalid_json" }, 400, cors); }
  const lang = body.lang === "de" ? "de" : "en";
  const messages = sanitize(body.messages);
  if (!messages) return json({ error: "invalid_messages" }, 400, cors);

  if (await budgetExceeded(ip)) return json({ error: "rate_limited" }, 429, cors);

  let base: string;
  try { base = await loadKnowledge(); } catch (err) {
    console.error("knowledge", err instanceof Error ? err.message : err);
    return json({ error: "knowledge_unavailable" }, 503, cors);
  }

  // Cache-Präfix: Regeln und Wissensbasis sind stabil (Breakpoint auf der
  // Wissensbasis), der Sprachhinweis variiert und kommt danach.
  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 1024,
    betas: ["server-side-fallback-2026-06-01"],
    fallbacks: [{ model: FALLBACK_MODEL }],
    system: [
      { type: "text", text: RULES },
      { type: "text", text: base, cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text", text: LANG_HINT[lang] },
    ],
    messages,
    output_config: { effort: "medium" },
  });

  const enc = new TextEncoder();
  let answer = "";
  let closed = false;
  let usage: Record<string, unknown> = {};
  const out = new ReadableStream({
    async start(ctrl) {
      const send = (ev: Record<string, unknown>) => {
        if (!closed) ctrl.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`));
      };
      try {
        for await (const ev of stream) {
          if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
            answer += ev.delta.text;
            send({ type: "text", text: ev.delta.text });
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === "refusal" && !answer) {
          const note = lang === "de"
            ? "Diese Frage kann ich hier nicht beantworten. Bitte wenden Sie sich über /pages/about/#band-contact an uns."
            : "I cannot answer that here. Please reach out via /pages/about/#band-contact.";
          answer = note;
          send({ type: "text", text: note });
        }
        send({ type: "done" });
        usage = {
          model: final.model,
          input_tokens: final.usage.input_tokens,
          output_tokens: final.usage.output_tokens,
          cache_read_tokens: final.usage.cache_read_input_tokens ?? 0,
        };
      } catch (err) {
        console.error("chat upstream error", err instanceof Error ? err.message : err);
        send({ type: "error", message: "upstream" });
      } finally {
        // Auch abgebrochene Antworten zählen für den Tagesdeckel (sie kosten ebenfalls)
        await logExchange({ lang, question: messages[messages.length - 1].content, answer: clean(answer), ...usage });
        if (!closed) ctrl.close();
      }
    },
    // Besucher hat die Verbindung getrennt: Anfrage an Claude abbrechen statt weiterzubezahlen
    cancel() {
      closed = true;
      stream.abort();
    },
  });

  return new Response(out, {
    headers: { ...cors, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" },
  });
});
