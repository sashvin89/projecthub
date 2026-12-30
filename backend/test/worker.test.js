import test from "node:test";
import assert from "node:assert/strict";
import worker, { validateProject } from "../src/index.js";
import { findDuplicate, safeSlug, ValidationError } from "../src/project.js";

function validProject(overrides = {}) {
  return {
    name: "Desk Plant Light",
    description: "A low-voltage desk light that turns on when a plant sensor reports dim conditions.",
    level: "Beginner",
    category: "Smart home",
    boards: ["Arduino UNO"],
    time: "30 minutes",
    working_principle: "An analog light sensor changes its voltage as the light changes, and the board switches an LED when the reading falls below the chosen threshold.",
    parts: ["1 x Arduino UNO with USB cable", "1 x LED and 220 ohm resistor"],
    wiring: [["D8", "220 ohm resistor to LED anode"], ["LED cathode", "GND"]],
    steps: ["Disconnect USB before wiring.", "Place the LED and resistor on the breadboard.", "Connect the LED circuit to pin D8 and GND.", "Check every wire, reconnect USB, and upload the sketch."],
    install: ["Install Arduino IDE and select Arduino UNO.", "Select the USB port and upload the sketch."],
    libraries: ["None needed"],
    code: "void setup(){ pinMode(8, OUTPUT); }\nvoid loop(){ digitalWrite(8, HIGH); delay(500); digitalWrite(8, LOW); }",
    testing: ["The LED blinks after upload."],
    troubleshooting: ["If the LED stays dark, check its direction and resistor path.", "If upload fails, select the correct board and USB port."],
    safety: ["Use low-voltage DC only; never connect this project to mains electricity.", "Disconnect USB or other power before changing wiring."],
    ...overrides
  };
}

class FakeStatement {
  constructor(db, sql) { this.db = db; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async first() {
    if (this.sql.includes("RETURNING request_count")) {
      const [digest, day, limit] = this.args;
      const key = `${digest}:${day}`;
      const count = this.db.limits.get(key) || 0;
      if (count >= limit) return null;
      this.db.limits.set(key, count + 1);
      return { request_count: count + 1 };
    }
    if (this.sql.includes("WHERE idempotency_key = ?")) {
      const row = [...this.db.rows.values()].find(item => item.idempotency_key === this.args[0]);
      return row ? { id: row.id, status: row.status } : null;
    }
    if (this.sql.includes("SELECT status FROM generation_requests")) {
      const row = this.db.rows.get(this.args[0]);
      return row ? { status: row.status } : null;
    }
    if (this.sql.includes("SELECT id, status, error")) {
      const row = this.db.rows.get(this.args[0]);
      return row ? { id: row.id, status: row.status, error: row.error, projectTitle: row.project_title, commitSha: row.commit_sha } : null;
    }
    if (this.sql.includes("SELECT * FROM generation_requests")) return this.db.rows.get(this.args[0]) || null;
    return null;
  }
  async run() {
    if (this.sql.includes("INSERT OR IGNORE INTO generation_requests")) {
      const [id, idempotencyKey, description] = this.args;
      if ([...this.db.rows.values()].some(row => row.idempotency_key === idempotencyKey)) return { meta: { changes: 0 } };
      this.db.rows.set(id, { id, idempotency_key: idempotencyKey, description, status: "Submitted", error: null, project_title: null, project_json: null, commit_sha: null, attempts: 0 });
      return { meta: { changes: 1 } };
    }
    if (this.sql.includes("UPDATE generation_requests") && this.sql.includes("RETURNING id")) {
      const [id] = this.args;
      const row = this.db.rows.get(id);
      if (!row || row.status !== "Failed") return { results: [] };
      row.status = "Submitted"; row.error = null; row.attempts += 1;
      return { results: [{ id }] };
    }
    if (this.sql.includes("UPDATE generation_requests")) {
      const [status, error, title, clearProject, projectJson, commitSha, id] = this.args;
      const row = this.db.rows.get(id);
      if (row) {
        row.status = status; row.error = error;
        if (title) row.project_title = title;
        if (clearProject) row.project_json = null;
        else if (projectJson) row.project_json = projectJson;
        if (commitSha) row.commit_sha = commitSha;
      }
      return { meta: { changes: row ? 1 : 0 } };
    }
    return { meta: { changes: 0 } };
  }
}

function fakeEnv() {
  return {
    DB: { rows: new Map(), limits: new Map(), prepare(sql) { return new FakeStatement(this, sql); } },
    GENERATION_QUEUE: { sent: [], async send(message) { this.sent.push(message); } },
    RATE_LIMIT_SECRET: "test-only-secret",
    GITHUB_OWNER: "owner",
    GITHUB_REPO: "repo",
    GITHUB_BRANCH: "main",
    GITHUB_TOKEN: "test-token",
    SITE_PROJECTS_URL: "https://site.example/projects.json",
    ALLOWED_ORIGINS: "https://sashvin89.github.io"
  };
}

test("generated projects pass the complete structural and wiring checks", () => {
  assert.equal(validateProject(validProject()).name, "Desk Plant Light");
});

test("rejects code pins missing from the wiring list", () => {
  assert.throws(() => validateProject(validProject({ code: "void setup(){pinMode(9, OUTPUT);} void loop(){digitalWrite(9,HIGH);}" })), /not shown in the wiring/);
});

test("rejects mains projects and incomplete component quantities", () => {
  assert.throws(() => validateProject(validProject({ parts: ["LED", "1 x resistor"] })), /quantity/);
  assert.throws(() => validateProject(validProject({ description: "A wall outlet project using 230V to control a lamp." })), /mains voltage/);
});

test("normalizes duplicate titles and produces safe website slugs", () => {
  assert.equal(findDuplicate(validProject({ name: "Desk-Plant-Light!" }), [{ name: "Desk Plant Light" }]), "Desk Plant Light");
  assert.equal(safeSlug("ESP32 Plant Monitor"), "esp32-plant-monitor");
});

test("API submission is queued once and status can be queried", async () => {
  const env = fakeEnv();
  const request = () => new Request("https://api.example/api/requests", {
    method: "POST",
    headers: { Origin: "https://sashvin89.github.io", "CF-Connecting-IP": "203.0.113.10", "Content-Type": "application/json" },
    body: JSON.stringify({ description: "A small ESP32 sensor display project", idempotencyKey: "12345678-1234-4234-8234-123456789abc" })
  });
  const first = await worker.fetch(request(), env);
  const second = await worker.fetch(request(), env);
  const firstBody = await first.json();
  const secondBody = await second.json();
  assert.equal(first.status, 202);
  assert.equal(firstBody.id, secondBody.id);
  assert.equal(env.GENERATION_QUEUE.sent.length, 1);
  const status = await worker.fetch(new Request(`https://api.example/api/requests/${firstBody.id}`, { headers: { Origin: "https://sashvin89.github.io" } }), env);
  assert.equal((await status.json()).status, "Submitted");
});

test("rejects browser calls from an unapproved origin", async () => {
  const result = await worker.fetch(new Request("https://api.example/health", { headers: { Origin: "https://example.org" } }), fakeEnv());
  assert.equal(result.status, 403);
});

test("OPTIONS response is a valid empty 204 response", async () => {
  const result = await worker.fetch(new Request("https://api.example/api/requests", { method: "OPTIONS", headers: { Origin: "https://sashvin89.github.io" } }), fakeEnv());
  assert.equal(result.status, 204);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), "https://sashvin89.github.io");
});

test("queue processing publishes then reports Published only after the live site confirms it", async () => {
  const env = fakeEnv();
  const id = "12345678-1234-4234-8234-123456789abc";
  env.DB.rows.set(id, { id, description: "An Arduino LED project", status: "Submitted", project_json: null });
  env.AI_MODEL = "test-model";
  env.AI = { async run() { return { response: JSON.stringify(validProject()) }; } };
  let projectData = [];
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.includes("api.github.com") && options.method === "PUT") {
      const payload = JSON.parse(options.body);
      const binary = atob(payload.content);
      projectData = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, char => char.charCodeAt(0))));
      return Response.json({ commit: { sha: "commit-abc" } });
    }
    if (url.includes("api.github.com")) {
      const filename = url.includes("library.json") ? "library" : url.includes("queue.json") ? "queue" : "projects";
      const data = filename === "projects" ? projectData : [];
      const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data))));
      return Response.json({ encoding: "base64", content: encoded, sha: `${filename}-sha` });
    }
    if (url.startsWith(env.SITE_PROJECTS_URL)) return Response.json(projectData);
    throw new Error(`Unexpected fetch: ${url}`);
  };
  let acknowledged = false;
  try {
    await worker.queue({ messages: [{ body: { requestId: id }, attempts: 1, ack() { acknowledged = true; }, retry() { assert.fail("Unexpected retry"); } }] }, env);
  } finally {
    globalThis.fetch = oldFetch;
  }
  assert.equal(acknowledged, true);
  assert.equal(projectData.length, 1);
  assert.equal(projectData[0].generation_id, id);
  assert.equal(env.DB.rows.get(id).status, "Published");
  assert.equal(env.DB.rows.get(id).commit_sha, "commit-abc");
});
