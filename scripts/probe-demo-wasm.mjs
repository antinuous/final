#!/usr/bin/env node
// Probe for the blood-web demo WASM module: instantiates with an empty import
// object, calls the ABI entry point across separate invocations, and checks
// the full demo route table plus cross-call in-memory item persistence.
//
// Usage: node scripts/probe-demo-wasm.mjs [path/to/demo.wasm]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const wasmPath = process.argv[2] || path.resolve(here, "../examples/demo-app/dist/demo.wasm");
const moduleBytes = fs.readFileSync(wasmPath);
const mod = await WebAssembly.compile(moduleBytes);
const imports = WebAssembly.Module.imports(mod);
if (imports.length !== 0) {
  throw new Error(`expected no WASM imports, got ${JSON.stringify(imports)}`);
}
const instance = await WebAssembly.instantiate(mod, {});
const e = instance.exports;
if (typeof e.memory !== "object") throw new Error("missing exported memory");
if (typeof e.blood_alloc !== "function" || typeof e.blood_free !== "function") throw new Error("missing allocator exports");
if (typeof e.blood_fw_call !== "function") throw new Error("missing blood_fw_call");
if (e.__wasm_call_ctors) e.__wasm_call_ctors();

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function buildRequest(method, target, headers = [], bodyBytes = new Uint8Array()) {
  let head = `${method} ${target} HTTP/1.1\r\nHost: localhost\r\n`;
  for (const [k, v] of headers) head += `${k}: ${v}\r\n`;
  if (bodyBytes.length > 0) head += `Content-Length: ${bodyBytes.length}\r\n`;
  head += "Connection: close\r\n\r\n";
  const headBytes = encoder.encode(head);
  const req = new Uint8Array(headBytes.length + bodyBytes.length);
  req.set(headBytes, 0);
  req.set(bodyBytes, headBytes.length);
  return req;
}

function callRaw(method, target, headers = [], body = "", initialOut = 4096) {
  const bodyBytes = typeof body === "string" ? encoder.encode(body) : body;
  const req = buildRequest(method, target, headers, bodyBytes);
  const inPtr = e.blood_alloc(req.length || 1, 1) >>> 0;
  if (!inPtr) throw new Error("blood_alloc(request) failed");
  new Uint8Array(e.memory.buffer, inPtr, req.length).set(req);
  let outLen = initialOut;
  let outPtr = e.blood_alloc(outLen, 1) >>> 0;
  if (!outPtr) throw new Error("blood_alloc(response) failed");
  let n = Number(e.blood_fw_call(inPtr, req.length, outPtr, outLen));
  let needed = -1;
  if (n < 0) {
    needed = -n;
    e.blood_free(outPtr, outLen);
    outLen = needed;
    outPtr = e.blood_alloc(outLen, 1) >>> 0;
    if (!outPtr) throw new Error("blood_alloc(retry) failed");
    n = Number(e.blood_fw_call(inPtr, req.length, outPtr, outLen));
  }
  if (n < 0 || n > outLen) throw new Error(`bad ABI length ${n} for out_len ${outLen}`);
  const raw = new Uint8Array(e.memory.buffer, outPtr, n).slice();
  e.blood_free(inPtr, req.length || 1);
  e.blood_free(outPtr, outLen);
  const text = decoder.decode(raw);
  const split = text.indexOf("\r\n\r\n");
  const head = split >= 0 ? text.slice(0, split) : text;
  const bodyText = split >= 0 ? text.slice(split + 4) : "";
  const status = Number(head.split(" ")[1]);
  return { status, head, body: bodyText, raw, needed };
}

let passed = 0;
function check(name, cond, extra = "") {
  if (!cond) {
    console.error("FAIL", name, extra.slice(0, 500));
    process.exitCode = 1;
  } else {
    passed += 1;
    console.log("PASS", name);
  }
}

let r = callRaw("GET", "/api/health");
check("health", r.status === 200 && r.body === '{"status":"ok","framework":"blood-web"}' && r.head.includes("Content-Type: application/json") && r.head.includes("Connection: close") && /\r\nContent-Length: 39\r\n/.test("\r\n" + r.head + "\r\n"), r.raw && decoder.decode(r.raw));

r = callRaw("GET", "/api/hello/ada?shout=1");
check("hello?shout=1", r.status === 200 && r.body === '{"hello":"ADA"}', r.body);
r = callRaw("GET", "/api/hello/ada");
check("hello", r.status === 200 && r.body === '{"hello":"ada"}', r.body);
r = callRaw("GET", "/api/hello/");
check("empty name does not match", r.status === 404 && r.body === '{"error":"not_found"}', r.body);

r = callRaw("POST", "/api/echo", [["Content-Type", "text/plain"]], "hello body");
check("echo", r.status === 200 && r.body === '{"contentType":"text/plain","body":"hello body"}' && /\r\nX-Blood-Echo: yes\r\n/.test("\r\n" + r.head + "\r\n"), r.head);
r = callRaw("POST", "/api/echo", [], "no content type");
check("echo empty content type", r.status === 200 && r.body === '{"contentType":"","body":"no content type"}', r.body);

r = callRaw("GET", "/api/items");
check("items initially empty", r.status === 200 && r.body === "[]", r.body);
r = callRaw("POST", "/api/items", [["Content-Type", "application/json"]], '{"name":"milk"}');
check("items create 1", r.status === 201 && r.body === '{"id":1,"name":"milk"}', r.body);
r = callRaw("POST", "/api/items", [["Content-Type", "application/json"]], '{"name":"eggs"}');
check("items create 2", r.status === 201 && r.body === '{"id":2,"name":"eggs"}', r.body);
r = callRaw("POST", "/api/items", [["Content-Type", "application/json"]], '{"bad":1}');
check("items malformed body -> 400", r.status === 400 && r.body === '{"error":"bad_request"}', r.body);

// Separate blood_fw_call invocations in the same instance must share state.
r = callRaw("GET", "/api/items");
check("items persist across calls", r.status === 200 && r.body === '[{"id":1,"name":"milk"},{"id":2,"name":"eggs"}]', r.body);
r = callRaw("GET", "/api/items/2");
check("item by id", r.status === 200 && r.body === '{"id":2,"name":"eggs"}', r.body);
r = callRaw("GET", "/api/items/99");
check("unknown item id", r.status === 404 && r.body === '{"error":"not_found"}', r.body);

r = callRaw("GET", "/api/redirect");
check("redirect", r.status === 302 && /\r\nLocation: \/api\/health\r\n/.test("\r\n" + r.head + "\r\n") && r.body === "", r.head);
r = callRaw("GET", "/api/no-content");
check("204", r.status === 204 && r.body === "" && r.head.includes("Content-Length: 0") && r.head.includes("Connection: close"), r.head);

r = callRaw("GET", "/api/protected");
check("protected 401", r.status === 401 && r.body === '{"error":"unauthorized"}' && /\r\nWWW-Authenticate: Bearer\r\n/.test("\r\n" + r.head + "\r\n"), r.head);
r = callRaw("GET", "/api/protected", [["Authorization", "Bearer secret"]]);
check("protected 200", r.status === 200 && r.body === '{"ok":true}', r.body);

r = callRaw("OPTIONS", "/api/cors");
check("cors preflight", r.status === 204 && r.body === "" && r.head.includes("Access-Control-Allow-Origin: *") && r.head.includes("Access-Control-Allow-Methods: GET, POST, OPTIONS") && r.head.includes("Access-Control-Allow-Headers: content-type, authorization"), r.head);
r = callRaw("GET", "/api/cors");
check("cors get", r.status === 200 && r.body === '{"cors":true}' && r.head.includes("Access-Control-Allow-Origin: *"), r.head);

r = callRaw("GET", "/api/boom");
check("boom error boundary", r.status === 500 && r.body === '{"error":"internal"}', r.body);
r = callRaw("GET", "/nope");
check("unknown path 404", r.status === 404 && r.body === '{"error":"not_found"}', r.body);
r = callRaw("DELETE", "/api/health");
check("wrong method 405 + Allow", r.status === 405 && r.body === '{"error":"method_not_allowed"}' && r.head.includes("Allow: GET, HEAD"), r.head);

r = callRaw("HEAD", "/api/hello/ada");
check("HEAD keeps headers, drops body", r.status === 200 && r.body === "" && r.head.includes("Content-Length: 15") && r.head.includes("Content-Type: application/json"), r.head);

// Retry contract: a tiny output buffer returns -needed, and retrying with the exact
// returned capacity writes that many response bytes.
r = callRaw("GET", "/api/items", [], "", 4);
check("negative required length reported", r.needed > 4 && r.status === 200 && r.body.startsWith('[{"id":1,'), JSON.stringify({ needed: r.needed, status: r.status }));

// A body larger than 64 KiB forces WASM memory growth and a response-buffer retry.
const bigBody = "x".repeat(70_000);
r = callRaw("POST", "/api/echo", [["Content-Type", "text/plain"]], bigBody, 1024);
const expectedBig = JSON.stringify({ contentType: "text/plain", body: bigBody });
check("70 KB echo body > 64 KB", r.status === 200 && r.body === expectedBig && r.needed > 1024, `status=${r.status} len=${r.body.length} needed=${r.needed}`);

if (process.exitCode) {
  console.error("SOME CHECKS FAILED");
} else {
  console.log(`ALL ${passed} CHECKS PASSED`);
}
