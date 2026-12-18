// A stand-in for a release source a package check's machines cannot reach, as
// GitHub's cannot a fork's address on its own tailnet (scripts/check-linux-package.sh,
// RELEASE_SOURCE_UNREACHABLE). It runs in the check's throwaway box, whose system
// trusts a throwaway authority for that one name and points the name at the box, and
// answers there with upstream's published releases: each read goes to upstream's
// release source unchanged, and its status, body and the headers a reader uses come
// back unchanged, a redirect included, never followed. The package's updater and the
// check then read, refuse and install real published releases through their own
// HTTPS checks, as they do against a reachable source.
//
// usage: node release-source-stand-in.mjs <certificate> <key> <log> <ready file>
// It listens on 127.0.0.1:443, logs one JSON line a read to <log>, and writes its
// process id to <ready file> once it listens.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request as upstreamRequest } from "node:https";
import { UPSTREAM_DOWNLOAD_BASE } from "./fork-release.ts";

const [certificate, key, log, ready] = process.argv.slice(2);
if (!certificate || !key || !log || !ready) throw new Error("usage: release-source-stand-in.mjs <certificate> <key> <log> <ready file>");
// The headers a reader of a release file uses; nothing else crosses.
const KEPT = ["content-type", "content-length", "location", "last-modified", "etag"];
const note = (line) => appendFileSync(log, `${JSON.stringify(line)}\n`);

const server = createServer({ cert: readFileSync(certificate), key: readFileSync(key) }, (incoming, answer) => {
  const path = incoming.url ?? "";
  if ((incoming.method !== "GET" && incoming.method !== "HEAD") || !path.startsWith("/")) {
    note({ method: incoming.method, path, status: 405 });
    answer.writeHead(405).end();
    return;
  }
  const headers = incoming.headers["user-agent"] ? { "User-Agent": incoming.headers["user-agent"] } : {};
  const relay = upstreamRequest(new URL(path.slice(1), UPSTREAM_DOWNLOAD_BASE), { method: incoming.method, headers, timeout: 60_000 }, (upstream) => {
    note({ method: incoming.method, path, status: upstream.statusCode });
    answer.writeHead(upstream.statusCode ?? 502, Object.fromEntries(KEPT.filter((name) => upstream.headers[name] !== undefined).map((name) => [name, upstream.headers[name]])));
    upstream.pipe(answer);
    upstream.on("error", () => answer.destroy());
  });
  relay.on("timeout", () => relay.destroy(new Error("upstream timed out")));
  relay.on("error", (error) => {
    note({ method: incoming.method, path, error: error.message });
    if (answer.headersSent) answer.destroy();
    else answer.writeHead(502).end();
  });
  relay.end();
});
server.on("tlsClientError", (error) => note({ tls: error.code ?? error.message }));
server.listen(443, "127.0.0.1", () => {
  note({ relays: UPSTREAM_DOWNLOAD_BASE });
  writeFileSync(ready, `${process.pid}\n`);
});
process.on("SIGTERM", () => {
  server.closeAllConnections();
  server.close();
});
