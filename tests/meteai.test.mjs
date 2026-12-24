import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const worker = fs.readFileSync(path.join(root, "meteai.js"), "utf8");

test("frontend inline JavaScript parses", () => {
  const marker = "<script>\\nconst METEAI_SUPABASE_URL";
  const start = html.indexOf(marker);
  const end = html.lastIndexOf("</script>");
  assert.notEqual(start, -1, "main frontend script exists");
  assert.ok(end > start, "main frontend script has a closing tag");
  const source = html.slice(start + "<script>".length, end);
  assert.doesNotThrow(() => new vm.Script(source), "frontend JavaScript syntax");
});

test("Cloudflare Worker is valid ES module JavaScript", () => {
  const temp = path.join(os.tmpdir(), "meteai-worker-check-" + process.pid + ".mjs");
  fs.writeFileSync(temp, worker);
  const result = spawnSync(process.execPath, ["--check", temp], { encoding: "utf8" });
  try { fs.unlinkSync(temp); } catch {}
  assert.equal(result.status, 0, result.stderr || result.stdout || "Worker syntax check failed");
});

test("image success requires a real decodable image", () => {
  assert.match(html, /blob\\.type\\.startsWith\\('image\\/'\\)/);
  assert.match(html, /img\\.naturalWidth/);
  assert.match(html, /Görsel dosyası boş veya bozuk geldi/);
});

test("code preview is isolated and blocks network access", () => {
  assert.match(html, /setAttribute\\('sandbox','allow-scripts'\\)/);
  assert.match(html, /connect-src 'none'/);
  assert.doesNotMatch(html, /sandbox[^>]*allow-same-origin/);
});

test("worker exposes linked web-search results and provider fallback", () => {
  assert.match(worker, /html\\.duckduckgo\\.com\\/html/);
  assert.match(worker, /citations:/);
  assert.match(worker, /Cloudflare Workers AI/);
  assert.match(worker, /pollinationsImage/);
});

test("private service-role credentials are not embedded in the frontend", () => {
  assert.doesNotMatch(html, /service_role|SUPABASE_SERVICE_ROLE_KEY/i);
});
