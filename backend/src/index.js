import { findDuplicate, normalizeName, safeSlug, validateProject, ValidationError } from "./project.js";

const MAX_DESCRIPTION_LENGTH = 1500;
const MAX_DAILY_REQUESTS_PER_IP = 5;
const MAX_PUBLISH_ATTEMPTS = 5;
const QUEUE_RETRIES = 8;
const encoder = new TextEncoder();

class RetryableError extends Error {
  constructor(message) {
    super(message);
    this.name = "RetryableError";
  }
}

function response(request, env, body, status = 200, extraHeaders = {}) {
  const origin = request.headers.get("Origin");
  const allowed = new Set(String(env.ALLOWED_ORIGINS || "").split(",").map(item => item.trim()).filter(Boolean));
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders
  });
  if (origin && allowed.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Vary", "Origin");
  }
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers });
}

function errorMessage(error) {
  if (error instanceof ValidationError) return error.message;
  if (error instanceof RetryableError) return "A temporary publishing problem occurred. The request will retry automatically.";
  return "The project could not be completed. You can retry this request.";
}

function parseRequestId(path) {
  const match = path.match(/^\/api\/requests\/([0-9a-f-]{36})(\/retry)?$/i);
  return match ? { id: match[1], retry: Boolean(match[2]) } : null;
}

async function statusFor(request, env, id) {
  const row = await env.DB.prepare(
    "SELECT id, status, error, project_title AS projectTitle, commit_sha AS commitSha, created_at AS createdAt, updated_at AS updatedAt FROM generation_requests WHERE id = ?"
  ).bind(id).first();
  if (!row) return response(request, env, { error: "Request not found." }, 404);
  return response(request, env, row);
}

async function digestIp(ip, day, secret) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${day}:${ip}`)));
  return [...signature].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function consumeRateLimit(request, env) {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip || !env.RATE_LIMIT_SECRET) throw new Error("Request protection is not configured.");
  const day = new Date().toISOString().slice(0, 10);
  const digest = await digestIp(ip, day, env.RATE_LIMIT_SECRET);
  const accepted = await env.DB.prepare(`
    INSERT INTO request_rate_limits (ip_digest, utc_day, request_count)
    VALUES (?, ?, 1)
    ON CONFLICT (ip_digest, utc_day) DO UPDATE SET request_count = request_count + 1
    WHERE request_count < ?
    RETURNING request_count
  `).bind(digest, day, MAX_DAILY_REQUESTS_PER_IP).first();
  return Boolean(accepted);
}

async function submitRequest(request, env) {
  let body;
  try {
    const raw = await request.text();
    if (raw.length > 8000) return response(request, env, { error: "The request is too large." }, 413);
    body = JSON.parse(raw);
  } catch {
    return response(request, env, { error: "Send a valid JSON request." }, 400);
  }
  const description = typeof body.description === "string" ? body.description.trim() : "";
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  if (description.length < 12 || description.length > MAX_DESCRIPTION_LENGTH) {
    return response(request, env, { error: `Describe the project in 12 to ${MAX_DESCRIPTION_LENGTH} characters.` }, 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(idempotencyKey)) {
    return response(request, env, { error: "A valid request key is required. Refresh the page and try again." }, 400);
  }

  const existing = await env.DB.prepare(
    "SELECT id, status FROM generation_requests WHERE idempotency_key = ?"
  ).bind(idempotencyKey).first();
  if (existing) return response(request, env, { id: existing.id, status: existing.status }, 202);
  if (!await consumeRateLimit(request, env)) {
    return response(request, env, { error: "This network has reached its daily request limit. Please try again tomorrow." }, 429);
  }

  const id = crypto.randomUUID();
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO generation_requests (id, idempotency_key, description, status) VALUES (?, ?, ?, 'Submitted')"
  ).bind(id, idempotencyKey, description).run();
  if (!inserted.meta?.changes) {
    const raced = await env.DB.prepare(
      "SELECT id, status FROM generation_requests WHERE idempotency_key = ?"
    ).bind(idempotencyKey).first();
    if (raced) return response(request, env, { id: raced.id, status: raced.status }, 202);
    return response(request, env, { error: "The request could not be saved. Please try again." }, 503);
  }
  try {
    await env.GENERATION_QUEUE.send({ requestId: id });
  } catch {
    await setFailed(env, id, "The generation queue is temporarily unavailable. Please retry.");
    return response(request, env, { id, status: "Failed", error: "The generation queue is temporarily unavailable. Please retry." }, 503);
  }
  return response(request, env, { id, status: "Submitted" }, 202);
}

async function retryRequest(request, env, id) {
  const changed = await env.DB.prepare(`
    UPDATE generation_requests
    SET status = 'Submitted', error = NULL, attempts = attempts + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ? AND status = 'Failed'
    RETURNING id
  `).bind(id).first();
  if (!changed) {
    const existing = await env.DB.prepare("SELECT status FROM generation_requests WHERE id = ?").bind(id).first();
    if (!existing) return response(request, env, { error: "Request not found." }, 404);
    return response(request, env, { error: `Only failed requests can be retried. Current status: ${existing.status}.` }, 409);
  }
  try {
    await env.GENERATION_QUEUE.send({ requestId: id });
  } catch {
    await setFailed(env, id, "The retry could not reach the generation queue. Try again shortly.");
    return response(request, env, { id, status: "Failed", error: "The retry could not reach the generation queue. Try again shortly." }, 503);
  }
  return response(request, env, { id, status: "Submitted" }, 202);
}

async function updateStatus(env, id, status, fields = {}) {
  const projectTitle = fields.projectTitle ?? null;
  const projectJson = fields.projectJson ?? null;
  const commitSha = fields.commitSha ?? null;
  const error = fields.error ?? null;
  const clearProject = Boolean(fields.clearProject);
  await env.DB.prepare(`
    UPDATE generation_requests
    SET status = ?,
        error = ?,
        project_title = COALESCE(?, project_title),
        project_json = CASE WHEN ? = 1 THEN NULL ELSE COALESCE(?, project_json) END,
        commit_sha = COALESCE(?, commit_sha),
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = ?
  `).bind(status, error, projectTitle, clearProject ? 1 : 0, projectJson, commitSha, id).run();
}

async function setFailed(env, id, error, clearProject = false) {
  await updateStatus(env, id, "Failed", { error, clearProject });
}

function makePrompt(description, titles) {
  const existing = titles.slice(0, 250).map(title => `- ${title}`).join("\n");
  return `Create a complete, original, low-voltage Arduino or ESP32 project from this request:
${description}

Existing project titles (avoid duplicates and near-duplicates):
${existing || "- No existing titles were supplied"}

Return one JSON object only. Use exactly these fields:
{
  "name": "short project title",
  "description": "clear summary",
  "level": "Beginner|Intermediate|Advanced",
  "category": "category",
  "boards": ["Arduino UNO"],
  "time": "estimated build time",
  "working_principle": "explain how the circuit and software work",
  "parts": ["1 x Arduino UNO with USB cable", "1 x component with exact specification"],
  "wiring": [["board pin or power rail", "component pin"], ["component pin", "board pin or ground"]],
  "steps": ["at least four safe, ordered build steps"],
  "install": ["IDE and board setup steps"],
  "libraries": ["required library and install notes, or None needed"],
  "code": "complete Arduino IDE sketch in one string",
  "testing": ["observable test result"],
  "troubleshooting": ["specific fault and check", "another specific fault and check"],
  "safety": ["Use low-voltage DC only; never connect this project to mains electricity.", "Disconnect USB or other power before wiring."]
}

Rules:
- Only use safe, low-voltage DC projects (24 V or less). Never create mains, wall-outlet, high-voltage, weapon, or hazardous chemical instructions.
- Make every component and quantity explicit. Include exact board, sensor, resistor, voltage, and power-supply specifications where needed.
- Wiring must name every active component connection and every code pin. Use wiring rows that can be rendered as from/to pairs.
- Code must be a complete sketch with setup() and loop(), pin definitions matching the wiring, and no placeholders such as YOUR_WIFI or TODO.
- Include board-specific voltage warnings, shared ground/power notes, libraries, a practical test, at least two troubleshooting items, and at least two safety notes.
- Include "working_principle" as plain text. Do not claim physical testing.
- Do not reuse or lightly rename an existing project. If the request is unsafe or cannot be completed safely, still return a JSON object with a short safe alternative project.
- Keep instructions clear for a beginner. Do not include Markdown fences or prose outside the JSON object.`;
}

async function generateProject(env, description, titles) {
  const result = await env.AI.run(env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
    messages: [
      { role: "system", content: "You are a careful Arduino and ESP32 project engineer. Follow the requested JSON format and low-voltage safety restrictions exactly." },
      { role: "user", content: makePrompt(description, titles) }
    ],
    response_format: { type: "json_object" },
    max_tokens: 5000,
    temperature: 0.2
  });
  console.log("AI result type:", typeof result);
console.log("AI result keys:", result && typeof result === "object" ? Object.keys(result) : []);
console.log("AI response type:", typeof result?.response);
console.log("AI nested result type:", typeof result?.result);
console.log("AI nested keys:", result?.result && typeof result.result === "object" ? Object.keys(result.result) : []);
  let content = result?.response ?? result?.result?.response;
  if (typeof content !== "string") throw new ValidationError("The AI response was empty or not text.");
  content = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(content);
  } catch {
    throw new ValidationError("The AI response was not valid project JSON. Please retry the request.");
  }
}

function decodeBase64Utf8(value) {
  const binary = atob(value.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function encodeBase64Utf8(value) {
  const bytes = encoder.encode(value);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

function githubHeaders(env) {
  if (!env.GITHUB_TOKEN) throw new Error("The GitHub publishing token is not configured.");
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "ProjectHub-AI-Backend"
  };
}

async function githubJson(env, url, options = {}) {
  let result;
  try {
    result = await fetch(url, { ...options, headers: { ...githubHeaders(env), ...(options.headers || {}) } });
  } catch {
    throw new RetryableError("GitHub could not be reached.");
  }
  if (result.status === 409 || result.status === 429 || result.status >= 500) {
    throw new RetryableError(`GitHub returned a temporary ${result.status} error.`);
  }
  if (!result.ok) {
    const message = result.status === 401 || result.status === 403
      ? "GitHub rejected the publishing credential. Check its repository and Contents permissions."
      : `GitHub rejected the project update (${result.status}).`;
    throw new Error(message);
  }
  return result.json();
}

function githubContentUrl(env, filename) {
  return `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/${filename}?ref=${encodeURIComponent(env.GITHUB_BRANCH || "main")}`;
}

async function readRepositoryProjects(env, filename) {
  const data = await githubJson(env, githubContentUrl(env, filename));
  if (data.encoding !== "base64" || typeof data.content !== "string") {
    throw new Error(`GitHub returned an unexpected ${filename} file format.`);
  }
  try {
    const projects = JSON.parse(decodeBase64Utf8(data.content));
    if (!Array.isArray(projects)) throw new Error("Not an array");
    return { projects, sha: data.sha };
  } catch {
    throw new Error(`The existing ${filename} file is not valid project JSON.`);
  }
}

function validateDuplicateTitle(project, collections) {
  const existing = collections.flat();
  const duplicate = findDuplicate(project, existing);
  if (duplicate) throw new ValidationError(`This project is too similar to the existing “${duplicate}” project. Please change the request and try again.`);
  const wantedSlug = safeSlug(project.name);
  if (!wantedSlug) throw new ValidationError("The generated project title is not usable.");
  if (existing.some(item => safeSlug(item.name ?? item.title) === wantedSlug)) {
    throw new ValidationError("A project with this website address already exists. Please try a different project description.");
  }
}

async function appendProject(env, requestId, project) {
  const apiUrl = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/contents/projects.json`;
  for (let attempt = 0; attempt < MAX_PUBLISH_ATTEMPTS; attempt += 1) {
    await updateStatus(env, requestId, "Validating", { projectTitle: project.name, projectJson: JSON.stringify(project), error: null });
    const [live, library, queued] = await Promise.all([
      readRepositoryProjects(env, "projects.json"),
      readRepositoryProjects(env, "library.json"),
      readRepositoryProjects(env, "queue.json")
    ]);
    const alreadyAdded = live.projects.find(item => item.generation_id === requestId);
    if (alreadyAdded) return { project: alreadyAdded, commitSha: null };
    validateDuplicateTitle(project, [live.projects, library.projects, queued.projects]);

    const publishedProject = { ...project, generation_id: requestId, status: "AI generated - not hardware tested" };
    const content = `${JSON.stringify([...live.projects, publishedProject], null, 1)}\n`;
    await updateStatus(env, requestId, "Publishing", { projectTitle: publishedProject.name, projectJson: JSON.stringify(project), error: null });
    let result;
    try {
      result = await githubJson(env, apiUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: `Generate ProjectHub project: ${publishedProject.name}`,
          content: encodeBase64Utf8(content),
          sha: live.sha,
          branch: env.GITHUB_BRANCH || "main"
        })
      });
    } catch (error) {
      if (error instanceof RetryableError && attempt + 1 < MAX_PUBLISH_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)));
        continue;
      }
      throw error;
    }
    return { project: publishedProject, commitSha: result.commit?.sha ?? null };
  }
  throw new RetryableError("The project file kept changing while this project was being published.");
}

async function isVisibleOnWebsite(env, requestId) {
  if (!env.SITE_PROJECTS_URL) throw new Error("The public ProjectHub projects URL is not configured.");
  let result;
  try {
    result = await fetch(`${env.SITE_PROJECTS_URL}?projecthub_check=${encodeURIComponent(requestId)}`, {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    return false;
  }
  if (!result.ok) return false;
  try {
    const projects = await result.json();
    return Array.isArray(projects) && projects.some(project => project.generation_id === requestId);
  } catch {
    return false;
  }
}

async function processGeneration(env, id) {
  const row = await env.DB.prepare("SELECT * FROM generation_requests WHERE id = ?").bind(id).first();
  if (!row || row.status === "Published") return { done: true };

  let project = row.project_json ? JSON.parse(row.project_json) : null;
  if (!project) {
    await updateStatus(env, id, "Generating", { error: null });
    const [live, library, queued] = await Promise.all([
      readRepositoryProjects(env, "projects.json"),
      readRepositoryProjects(env, "library.json"),
      readRepositoryProjects(env, "queue.json")
    ]);
    const titles = [...live.projects, ...library.projects, ...queued.projects]
      .map(item => `${item.name ?? item.title ?? "Untitled"}: ${String(item.description ?? "").slice(0, 160)}`);
    project = await generateProject(env, row.description, titles);
  }

  await updateStatus(env, id, "Validating", { projectTitle: typeof project?.name === "string" ? project.name : null, projectJson: JSON.stringify(project), error: null });
  validateProject(project);
  const published = await appendProject(env, id, project);
  await updateStatus(env, id, "Publishing", { projectTitle: published.project.name, projectJson: JSON.stringify(project), commitSha: published.commitSha, error: null });
  if (!await isVisibleOnWebsite(env, id)) return { done: false, projectTitle: published.project.name };
  await updateStatus(env, id, "Published", { projectTitle: published.project.name, commitSha: published.commitSha, projectJson: JSON.stringify(project), error: null });
  return { done: true, projectTitle: published.project.name };
}

async function consumeQueue(batch, env) {
  for (const message of batch.messages) {
    const id = message.body?.requestId;
    if (typeof id !== "string") {
      message.ack();
      continue;
    }
    try {
      const result = await processGeneration(env, id);
      if (result.done) message.ack();
      else if (message.attempts <= QUEUE_RETRIES) message.retry({ delaySeconds: Math.min(15 * message.attempts, 180) });
      else {
        await setFailed(env, id, "The project was committed but the website has not confirmed the deployment yet. Retry to check again.");
        message.ack();
      }
    } catch (error) {
      const retryable = error instanceof RetryableError;
      if (retryable && message.attempts <= QUEUE_RETRIES) {
        message.retry({ delaySeconds: Math.min(15 * message.attempts, 180) });
        continue;
      }
      await setFailed(env, id, errorMessage(error), error instanceof ValidationError);
      message.ack();
    }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const allowed = new Set(String(env.ALLOWED_ORIGINS || "").split(",").map(item => item.trim()).filter(Boolean));
    if (origin && !allowed.has(origin)) return response(request, env, { error: "This website is not allowed to use the ProjectHub API." }, 403);
    if (request.method === "OPTIONS") {
      return response(request, env, {}, 204, {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400"
      });
    }

    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") return response(request, env, { ok: true, service: "ProjectHub AI backend" });
    if (request.method === "POST" && url.pathname === "/api/requests") return submitRequest(request, env);
    const parsed = parseRequestId(url.pathname);
    if (parsed && request.method === "GET" && !parsed.retry) return statusFor(request, env, parsed.id);
    if (parsed && request.method === "POST" && parsed.retry) return retryRequest(request, env, parsed.id);
    return response(request, env, { error: "Endpoint not found." }, 404);
  },

  async queue(batch, env) {
    await consumeQueue(batch, env);
  },

  async scheduled(controller, env) {
    await env.DB.prepare("DELETE FROM request_rate_limits WHERE utc_day < date('now', '-7 days')").run();
  }
};

export { consumeRateLimit, consumeQueue, generateProject, isVisibleOnWebsite, normalizeName, parseRequestId, processGeneration, safeSlug, submitRequest, validateProject };
