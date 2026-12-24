# Security

## Reporting a vulnerability

Please don't open a public issue for a security problem.

Use GitHub's private vulnerability reporting on this repository (**Security → Report a vulnerability**).

Include the version (page footer, or `GET /health`), what an attacker can do, and the steps to reproduce. Leave out real device configs and credentials: describe them, or send a redacted copy.

## Supported versions

Only the latest release gets fixes while NetHelper is at 0.x.

## Security model

What NetHelper protects, so you can judge a report or a deployment:

- **Secrets at rest**: device credentials, cloud API secrets, Git mirror credentials, notification webhooks, the app backup passphrase and SFTP login, the header values of automation HTTP Request steps, service checks' sign-in secrets and RADIUS shared secrets, and the AI provider key are encrypted in the database with `ENCRYPTION_KEY` (AES-256-GCM), and the API never returns them unmasked. A stored secret is reused only for the server it was entered for: changing the host of a mail server, SFTP destination, webhook, cloud integration, HTTP Request step, service check or AI endpoint needs the secret typed again. There is no default key; changing it requires `npm run key:rotate`.
- **Config backups contain secrets** (device configs hold password hashes, SNMP communities, RADIUS keys). Their contents are visible only to admins and operators. The flat backup files and the Git mirror are not encrypted, so protect the data volume and keep the mirror's repository private. Cloud-scope backups replace secrets with keyed fingerprints.
- **Automation HTTP Request steps** call a URL an operator chooses. Addresses on the NetHelper host itself (loopback, link-local such as cloud metadata, unspecified) are refused, checked on the address actually connected to, so a DNS name pointing there is refused too; redirects are not followed and only the first 500 characters of the answer are kept in run history. LAN addresses are allowed.
- **AI steps and the Ask panel** ([`docs/AI_STEPS.md`](docs/AI_STEPS.md)) are off until an admin turns them on in Settings → AI. NetHelper then sends what a step or question reads to the model provider set there. With Anthropic that data leaves your network, under your account's terms; with an endpoint on your own network it stays in. An admin picks which kinds of data and which devices may be sent; config content is off by default and always scrubbed of secrets, and MAC and IP addresses, usernames and client hostnames are replaced by tokens unless an admin turns that off (device names, port labels and names in free text are not replaced). A question reads with the asker's own role, a step with its automation owner's, operator at most. An answer that drew on config data is hidden from viewers.
- **Prompt injection**: hostnames, port descriptions, LLDP names and cloud alarm text are written by whoever controls the device, and a model may follow instructions in them. So the model only informs: its tools only read, and it can't pick a recipient or a URL. The few actions it may propose (acknowledge an alert, read a switch's ports, take a backup) run only after a person approves them, and none writes to a device or a cloud. Treat an answer as a lead, not as fact.
- **The AI endpoint** is a URL an admin enters, and it may be on the NetHelper host itself (a local Ollama); redirects are not followed.
- **Application backups** (Settings → App Backup, admins only) hold the whole database (password hashes, credentials encrypted with `ENCRYPTION_KEY`) and every config backup. Archives are written mode 0600 and can be encrypted with a passphrase (AES-256-GCM, key from scrypt). Only an encrypted archive can contain `ENCRYPTION_KEY`, and only when an admin turns that on.
- **Accounts**: no self-signup; admins create users. Passwords are bcrypt-hashed, at least 12 characters, and login, refresh and password-change attempts are rate-limited. Logging out revokes the refresh token; an access token already issued stays valid until it expires (`JWT_EXPIRES_IN`, default 1 hour). Changing a password or an admin reset ends every session at once: the refresh token is revoked, and access tokens already issued and open real-time connections are refused, because each token carries the user's session version. Both also revoke the user's MCP API tokens.
- **API tokens and the MCP server** ([`docs/MCP.md`](docs/MCP.md)): a personal `nh_…` token lets an AI assistant call NetHelper's read-only MCP tools at `/mcp`, or, with the `metrics` class, a monitoring tool read `/metrics`, `/metrics/inventory` and `/metrics/check` once an admin has turned metrics export on ([`docs/METRICS.md`](docs/METRICS.md)), and nothing else (the REST API refuses it). It is shown once and stored as a SHA-256 hash, expires within a year, and acts with the lower of its own role and its owner's current role, only within the data classes and device groups it was given; config content needs a class only an admin grants and is always scrubbed of secrets. Every tool call is in the audit log. Whatever a tool returns goes to the assistant's model provider. Text from devices and clouds inside tool results is attacker-writable, which is why no tool can change anything.
- **Device trust**: NetHelper does not pin device SSH host keys or HTTPS certificates yet (switches ship self-signed ones). Anyone who can edit devices (operators and admins) can point a device at another address and link a stored device credential to it, and the credential (with a Cisco enable secret) then goes to that address. Give the operator role only to people you would trust with device credentials. Pinning per device is on the roadmap.
- **Viewers** see the inventory, including Port Identity: what is plugged into each port (MAC, vendor, IP, hostname, the 802.1X user name and the cloud's classification) and port notes with their history. Config contents, the address lookup and every change need operator or admin.
- **Read-only toward devices and clouds**: NetHelper never writes configuration to a device or a cloud. Use device accounts with only the rights listed in [`docs/GETTING_STARTED.md`](docs/GETTING_STARTED.md).
- **Transport**: the Docker install serves plain HTTP; put TLS in front of it anywhere but a trusted management network ([`docs/INSTALL.md`](docs/INSTALL.md#tls)). The bare-metal nginx site is TLS-only.
- **Logs** mask values under secret-looking keys. Still review logs before sharing them.
- **One instance per database**: the live monitor, alert settle timers, cloud event streams, notification digests and job overlap guards are in memory.

Out of scope: attacks that need an admin account, or shell access to the NetHelper host.
