/**
 * Personal API tokens for the MCP server (Settings → API tokens). Value lists
 * mirror backend/src/constants/ai.js (parity-tested in api-tokens.spec.js).
 */

export const DATA_CLASSES = [
  { value: 'inventory', title: 'Inventory', description: 'Device names, models, platforms, status, alerts and activity' },
  { value: 'network', title: 'Network', description: 'Topology, neighbors, VLANs, port state, PoE and spanning tree' },
  { value: 'identity', title: 'Identity', description: 'Who is on the network: client MACs, IP addresses, hostnames and usernames' },
  { value: 'config', title: 'Configuration', description: 'Configuration text and diffs with secrets removed. Only an administrator can grant it, and it works only for operators and administrators.' },
]

// What a user may pick for their own token; config is granted by an admin.
export const SELF_SERVICE_DATA_CLASSES = ['inventory', 'network', 'identity']
export const CONFIG_ROLES = ['admin', 'operator']

export const DEFAULT_DATA_CLASSES = ['inventory', 'network']
export const DEFAULT_EXPIRY_DAYS = 90
export const MAX_NAME_LENGTH = 60
export const EXPIRY_OPTIONS = [
  { value: 30, title: '30 days' },
  { value: 90, title: '90 days' },
  { value: 180, title: '180 days' },
  { value: 365, title: '1 year' },
]

const ROLES = ['viewer', 'operator', 'admin']
const ROLE_TITLES = { viewer: 'Viewer', operator: 'Operator', admin: 'Admin' }

/** Roles a token may have: the creator's own and below. */
export function rolesUpTo (role) {
  const top = ROLES.indexOf(role)
  return ROLES.slice(0, top + 1).reverse().map((value) => ({ value, title: ROLE_TITLES[value] }))
}

export const roleTitle = (role) => ROLE_TITLES[role] || role
export const classTitle = (value) => DATA_CLASSES.find((c) => c.value === value)?.title || value

/** Display text for the token's id: nh_ plus the stored prefix. */
export const tokenLabel = (token) => `nh_${token.prefix}…`

/**
 * Data classes listed on the token that have no effect: config on a token
 * whose role (or whose owner's role) can't read configs.
 */
export function inactiveClasses (token, ownerRole) {
  const role = ROLES.indexOf(token.role) <= ROLES.indexOf(ownerRole ?? token.role) ? token.role : ownerRole
  return (token.dataClasses || []).filter((c) => c === 'config' && !CONFIG_ROLES.includes(role))
}

const DAY_MS = 24 * 60 * 60 * 1000

/** { text, color } for the Expires column. */
export function expiryInfo (token, now = Date.now()) {
  const left = new Date(token.expiresAt).getTime() - now
  if (token.expired || left <= 0) return { text: 'Expired', color: 'error' }
  const days = Math.ceil(left / DAY_MS)
  return { text: days === 1 ? 'in 1 day' : `in ${days} days`, color: days <= 7 ? 'warning' : undefined }
}

/** The MCP endpoint: same origin as the app (nginx and the Vite dev server proxy /mcp). */
export const mcpEndpoint = (origin) => `${String(origin || '').replace(/\/+$/, '')}/mcp`

/** Ways to add NetHelper to an MCP client with a token (docs/MCP.md has the rest). */
export function mcpSetup (endpoint, token) {
  return [
    {
      key: 'claude-code',
      title: 'Claude Code',
      text: `claude mcp add --transport http nethelper ${endpoint} --header "Authorization: Bearer ${token}"`
    },
    {
      // Through the mcp-remote bridge; the header in env, so spaces survive on Windows.
      key: 'claude-desktop',
      title: 'Claude Desktop (claude_desktop_config.json)',
      text: JSON.stringify({
        mcpServers: {
          nethelper: {
            command: 'npx',
            args: ['mcp-remote', endpoint, '--header', 'Authorization:${AUTH_HEADER}'],
            env: { AUTH_HEADER: `Bearer ${token}` }
          }
        }
      }, null, 2)
    },
    {
      key: 'other',
      title: 'Other clients (Streamable HTTP)',
      text: `URL: ${endpoint}\nHeader: Authorization: Bearer ${token}`
    }
  ]
}
