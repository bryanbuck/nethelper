# Connecting an AI assistant (MCP)

NetHelper runs an [MCP](https://modelcontextprotocol.io) server, so an AI assistant you already use (Claude Code, Claude Desktop, or any client that speaks MCP over Streamable HTTP) can answer questions from what NetHelper has collected, across every vendor and cloud at once: "which switches are offline and why?", "where is this MAC plugged in?", "what loses connectivity if this uplink goes down?", "what changed on this switch last night?".

It is **read-only**. No tool changes anything, contacts a device or a cloud, or returns a credential. The assistant signs in with a personal **API token** that you create, and it sees no more than the token allows.

> **Status:** on the `feat/ai-mcp` branch, not in a release yet (ROADMAP item 25).

## What your assistant can see

A token carries:

- **A role**, at most your own. It is re-checked at every request: if an admin lowers your role, the token loses access with you.
- **Data classes**: which kinds of data it can read. A tool outside them is not listed at all.

  | Class | What it covers | Who can grant it |
  |---|---|---|
  | `inventory` | Devices, status, alerts, history, the Activity feed | Anyone, on their own token |
  | `metrics` | No MCP tools: it lets a monitoring tool read `/metrics`, `/metrics/inventory` and `/metrics/check` ([METRICS.md](METRICS.md)). Offered only once an admin turns metrics export on (Settings → Monitoring) | Anyone, on their own token |
  | `network` | LLDP/CDP neighbors, switch ports (link, VLANs, PoE, spanning tree), blast radius | Anyone, on their own token |
  | `identity` | Wired clients: MAC, IP, hostname, 802.1X user name; port owners | Anyone, on their own token |
  | `config` | Config diffs, with every secret replaced by a fingerprint | An admin only, and it works only for operators and admins |

  New tokens get `inventory` and `network`.
- **Device groups** (optional): only devices in those groups. Anything else is "not found", never "forbidden"; a neighbor outside the groups shows only the name it announced over LLDP/CDP.
- **An expiry**, from 1 to 365 days (default 90).

Config never leaves unscrubbed: passwords, SNMP communities, RADIUS/TACACS keys and pre-shared keys become fingerprints such as `[REDACTED hmac:1a2b…]`, so the assistant can tell that a secret changed but not what it is. A platform the scrubber has no rules for is refused rather than sent.

**Your assistant sends what it reads to its model provider.** Pick data classes and groups with that in mind; `identity` is personal data about the people on your network.

## Create a token

1. **Settings → MCP Access → New token.** Name it after the assistant ("Claude Code on my laptop"), pick the role, data classes, device groups and expiry.
2. Copy the token. NetHelper shows it **once** and stores only a hash.
3. The same dialog shows the setup for Claude Code and Claude Desktop with your token and this NetHelper's address filled in.

Revoke a token on the same page (admins can revoke anyone's). Changing your password, or an admin resetting it, revokes all your tokens. A token works only for the MCP endpoint, never for signing in or for the REST API.

## Add NetHelper to your assistant

The endpoint is `https://<your NetHelper>/mcp`, on the same address as the web UI (both nginx configs and the Vite dev server forward it to the backend). A bare-metal install set up before 0.9.2 needs the `location = /mcp` block from `deploy/nginx/nethelper.conf` added to its nginx site (upgrades don't change it). The assistant must be able to reach that address, and anywhere outside a trusted management network it should be HTTPS ([TLS](INSTALL.md#tls)): the token travels in a header.

**Claude Code**

```sh
claude mcp add --transport http nethelper https://nethelper.example.com/mcp \
  --header "Authorization: Bearer nh_…"
```

Add `--scope user` to have it in every project. `/mcp` inside Claude Code lists it.

**Claude Desktop**, through the [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) bridge (needs Node.js), in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "nethelper": {
      "command": "npx",
      "args": ["mcp-remote", "https://nethelper.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer nh_…" }
    }
  }
}
```

The header value is in `env` because Claude Desktop on Windows doesn't keep spaces inside `args`.

**Other clients**: any MCP client with Streamable HTTP and custom headers. URL `https://<your NetHelper>/mcp`, header `Authorization: Bearer nh_…`.

**Testing**: `npx @modelcontextprotocol/inspector`, transport "Streamable HTTP", the URL above and the `Authorization` header.

## Tools

| Tool | Class | What it answers |
|---|---|---|
| `fleet_summary` | inventory | Device counts by status, type, vendor and platform; open alerts by severity |
| `find_devices` | inventory | Devices by name, IP, MAC or serial (or part of one), status, type, vendor, platform, group |
| `get_device` | inventory | One device: status from ping and its cloud, open alerts, last config backup |
| `list_alerts` | inventory | NetHelper's alerts, or one by id |
| `list_checks` | inventory | Service checks (TCP port, web page, certificate, DNS, greeting, NTP): status, last result, recent changes |
| `device_history` | inventory | A device's status over 4 h, 24 h, 7 d or 30 d: ping and cloud lanes, availability, backups, restarts |
| `activity` | inventory | The fleet's Activity feed: status changes, restarts, config changes, alerts, cloud alarms |
| `device_neighbors` | network | What a device sees on each port over LLDP/CDP or its cloud's topology |
| `port_details` | network | A switch's ports, or one port in full: link, VLANs, PoE, spanning tree, neighbors, cloud alarms, notes; the clients on it with `identity` |
| `blast_radius` | network | What loses its path to the gateways if a device, or one port, goes down |
| `where_is` | identity | Find a wired client by MAC, IP, hostname, user name, vendor or kind ("printer") |
| `who_has_address` | identity | Everything stored about one IP or MAC: devices, sightings (and conflicts), LLDP neighbors, the last discovery scan |
| `config_diff` | config (operator+) | A device's latest config change (or any two backups), scrubbed |

Tools take a device by name, IP, serial, MAC or id. Results are what NetHelper last collected, not a live read: `blast_radius` works from the collected links (not the forwarding path), and wireless clients are not collected.

**Prompts** (your client may offer them as slash commands): `triage_alert` (gather what is known around an alert and write a probable cause) and `explain_change` (explain a config change and flag risky parts; needs `config`).

## Limits and the audit trail

- Each token may make `MCP_RATE_LIMIT_MAX` requests a minute (default 120); failed sign-ins are limited per address like logins. `MCP_ENABLED=false` turns the endpoint off ([CONFIGURATION.md](CONFIGURATION.md)).
- Every tool call is recorded in the audit log (tool, arguments, token, rows returned, refused calls too). Tokens show when they were last used and from where.
- Text that came from devices and clouds (hostnames, port descriptions, LLDP, alarm summaries) can be written by anyone who controls such a device. NetHelper tells the assistant to treat it as data, and since every tool is read-only, a planted instruction can at worst skew an answer.
