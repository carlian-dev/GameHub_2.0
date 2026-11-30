// scripts/404-middleware.js
// Connect middleware for live-server: serves Frontend/404.html with HTTP 404
// for any request that does not match a real file or directory on disk.
//
// How it works:
//   live-server pushes middleware BEFORE the static file handler (connect.static).
//   We check whether the resolved path exists as a file (or index.html inside a
//   directory).  If it does, we call next() to let the static handler serve it.
//   If not, we stream 404.html ourselves with the proper HTTP 404 status.

const fs   = require("fs");
const path = require("path");

// Resolve root to Frontend/ relative to this script's location.
const root = path.resolve(__dirname, "..", "Frontend");

module.exports = function notFoundMiddleware(req, res, next) {
  // Only intercept GETs/HEADs for pages (skip live-server's internal
  // websocket and livereload requests).
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  if (req.url && req.url.startsWith("/livereload")) return next();

  // Strip query string / hash
  const urlPath = (req.url || "/").split("?")[0].split("#")[0];

  // Decode percent-encoded characters
  let decoded;
  try { decoded = decodeURIComponent(urlPath); } catch (e) { decoded = urlPath; }

  const resolved = path.join(root, decoded);

  // Security: don't allow traversal above root
  if (!resolved.startsWith(root)) return next();

  // Check if the path is a real file or a directory with an index.html
  try {
    const stat = fs.statSync(resolved);
    if (stat.isFile()) return next(); // Real file — let static handler serve it
    if (stat.isDirectory()) {
      // Check for index.html inside the directory
      const idx = path.join(resolved, "index.html");
      if (fs.existsSync(idx)) return next();
      // Directory without index — let serveIndex handle the listing
      return next();
    }
  } catch (_e) {
    // Path does not exist — this is a 404.
  }

  // If the URL has a known static-asset extension, let it fall through —
  // browsers won't render HTML for missing .css, .js, .png, etc. anyway.
  // Everything else (no extension, .html, .htm, typos like .html1) gets
  // the custom 404 page.
  const ASSET_EXTS = new Set([
    ".css", ".js", ".mjs", ".map", ".json",
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".ico", ".avif",
    ".woff", ".woff2", ".ttf", ".eot", ".otf",
    ".mp4", ".webm", ".ogg", ".mp3", ".wav",
    ".pdf", ".zip", ".xml", ".txt",
  ]);
  const ext = path.extname(decoded).toLowerCase();
  if (ext && ASSET_EXTS.has(ext)) return next();

  // Serve 404.html
  const errorPage = path.join(root, "404.html");
  if (!fs.existsSync(errorPage)) return next(); // No custom page; fall through

  res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
  if (req.method === "HEAD") return res.end();
  fs.createReadStream(errorPage).pipe(res);
};
