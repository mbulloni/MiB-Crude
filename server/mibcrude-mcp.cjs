#!/usr/bin/env node
'use strict';
// MCP server (stdio) for one MiB-Crude project: connections and queries for AI assistants.
//   node server/mibcrude-mcp.cjs --project /path/to/project
// Installed app: mib-crude --mcp --project /path/to/project
const { projectDir, serve } = require('../core/mcp.cjs');
try {
  serve({ dir: projectDir(), version: require('../package.json').version });
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exit(1);
}
