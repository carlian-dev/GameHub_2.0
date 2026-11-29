// scripts/start-frontend.js
// Starts live-server with the custom 404 middleware loaded programmatically,
// avoiding the CLI --middleware path-resolution issue (require from CWD vs.
// from live-server's own directory).
const path       = require("path");
const liveServer = require("live-server");

const root       = path.resolve(__dirname, "..", "Frontend");
const middleware  = require(path.resolve(__dirname, "404-middleware.js"));

liveServer.start({
  root,
  host:       "localhost",
  port:       5500,
  open:       false,
  middleware: [middleware],
  logLevel:   2,       // errors only (same as default)
});
