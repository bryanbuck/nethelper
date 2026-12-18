/**
 * The AI tool registry with every tool loaded. Require this, not registry.js,
 * from a transport (the MCP server, automation AI steps).
 */
const registry = require('./registry');

require('./inventory');
require('./history');
require('./network');
require('./identity');
require('./config');
require('./checks');

module.exports = registry;
