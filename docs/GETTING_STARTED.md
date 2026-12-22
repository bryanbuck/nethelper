# Getting started

Your first hour with NetHelper, after it's installed (the [README](../README.md#install) has the short way, [`INSTALL.md`](INSTALL.md) the rest) and the first admin exists. What each platform supports, and known limits: [`SUPPORT.md`](SUPPORT.md).

## Before you start

Have these ready:

- **Cloud API access**, if your devices are cloud-managed. NetHelper only reads from clouds, so a read-only role is enough where the cloud offers one:
  - **Aruba Central** (New Central only): an API client from HPE GreenLake (client ID and secret; a Workspace ID for a GreenLake-platform client), and your cluster (e.g. US-West-4; pick **Custom…** and type the API base URL for an unlisted private instance). The smallest GreenLake role that works hasn't been pinned down yet.
  - **Juniper Mist**: an org API token with read access (a read-only token is what was tested), and the org's region.
  - **Cisco Meraki** (preview): API access enabled for the organization (Organization → API & Webhooks), an API key of an administrator with read-only access (your profile → API access), the organization ID (Organization → Settings) and the region. More in [`MERAKI.md`](MERAKI.md).
- **A device account for NetHelper** on each directly reached device, with the rights in the table below. Give NetHelper its own account rather than reusing a person's.
- **Network reach** from the NetHelper host: ICMP for status; HTTPS 443 (AOS-CX REST), NETCONF 830 (Junos) or SSH 22 (AOS-S, Cisco IOS/IOS-XE, the Junos fallback) for backups and tests; HTTPS to each cloud. The full list is in [`INSTALL.md` → Network](INSTALL.md#network).

| Platform | Account needs | Also on the device |
|---|---|---|
| AOS-CX | A dedicated local user. Read-only has not been confirmed for every feature yet; an administrator account is known to work | `https-server rest access-mode read-write` (NetHelper only reads, but `read-only` mode hasn't been tried), `https-server vrf <vrf>` on the VRF NetHelper reaches. AOS-CX allows 6 REST sessions per user: NetHelper holds up to 2 short ones on a switch, plus one standing session while **Always monitor** is on |
| AOS-S | **Manager** level. An operator login can't read `running-config` | SSH enabled |
| Junos | A login class with `view` and `view-configuration`, e.g. `set system login class nethelper-ro permissions [ view view-configuration ]` | `set system services netconf ssh` (otherwise NetHelper falls back to the SSH CLI). On a Mist-managed switch, add the class through Mist's Additional CLI Commands |
| Cisco IOS / IOS-XE | **Privilege 15**, e.g. `username nethelper privilege 15 secret …`. Or any login plus the switch's enable secret, entered as **Enable Secret** on the device credential | SSH enabled (a crypto image, an RSA key, `login local` or AAA on the vty lines) |
| Central / Mist / Meraki | Nothing on the device: NetHelper asks the cloud | |

Switch-side details found on real hardware: [`hardware/AOS_CX_NOTES.md`](hardware/AOS_CX_NOTES.md), [`hardware/AOS_S_NOTES.md`](hardware/AOS_S_NOTES.md), [`hardware/IOS_NOTES.md`](hardware/IOS_NOTES.md), [`hardware/JUNOS_NOTES.md`](hardware/JUNOS_NOTES.md).

## 1. Sign in and secure your account

Sign in with the admin the install created, then change its password from the account menu (top right). Passwords are at least 12 characters.

## 2. Connect your clouds

**Settings → API Credentials → Cloud Integrations → Add Integration.** Pick the provider, enter the credentials, then **Test**. A failed test shows the provider's own error on the card.

Then go to **Devices** and click **Sync**. Every device the cloud knows appears with its vendor, model, IP, firmware and cloud status. After that, NetHelper syncs hourly and refreshes cloud status every 5 minutes by itself.

## 3. Add directly managed devices

Either:

- **Devices → Add Device**: name, IP, vendor and platform; or
- **Discovery**: scan a subnet you're allowed to scan, then **Import** the hosts you want. Only scan networks you're responsible for.

A cloud-managed AOS-CX or Mist-managed EX switch can be read directly too (config backups, LLDP neighbors, and on AOS-CX the Live tab). Give it a device credential as in the next step.

## 4. Add device credentials and test them

1. **Settings → API Credentials → Add Credential**: the account from the table above. Credentials are encrypted at rest and never shown again. You can also create one without leaving the device: **Add credential** is the first entry of the credential list in Add Device, Edit Device and the **Credential** bulk action, and the new credential is selected for you.
2. On **Devices**, select the devices that use it and choose **Credential** in the bar above the table. The preview says which devices it skips (for example cloud-only APs, which NetHelper never reaches directly) and why.
3. Run the connection test from the same dialog, or **Test Connection** on a device's page. A pass means NetHelper logged in to the device itself. A cloud-only device shows its cloud's view instead.

When a test fails with "rejected the username or password", check the account on the device. When it times out, check reachability and the service (REST, SSH, NETCONF).

## 5. Back up configurations

On a device's page, **Back Up Now**, or **Config Backups → Run Backup Now** for many at once. Run it again later: an unchanged config is recorded as unchanged, and a changed one gets a diff you can view on **Config Backups**. Schedules are on the same page's **Schedules** tab.

Backups contain secrets, so only admins and operators can see their contents.

Optional: **Settings → Git Mirror** (admins) commits every backup to a Git repository. Use a **private** repository and a deploy key made for it, never your personal key (mounting the key: [`INSTALL.md`](INSTALL.md#where-data-lives)).

Back up NetHelper itself too: an admin turns on scheduled backups under **Settings → App Backup** (the database and the config backups in one archive), and keeps the archives and a copy of `ENCRYPTION_KEY` off the server: the same page can copy each archive to another server over SFTP. Restore steps: [`OPERATIONS.md`](OPERATIONS.md#backup-and-restore).

## 6. Status and alerts

The status column comes from ping first, then the cloud:

| Status | Meaning |
|---|---|
| online | Answers ping, or isn't pinged (no IP) and its cloud reports it online |
| offline | Doesn't answer ping and its cloud (if any) agrees, or isn't pinged and its cloud reports it offline |
| warning | The cloud and ping disagree: the cloud says online but ping fails (no route or ICMP filtered), or the cloud says offline but its address answers (possibly another device now has that IP). Hover the status for the reason |
| unknown | Nothing has observed it: a device with no cloud that hasn't been pinged yet, or whose ping is turned off |

**Other devices worth keeping an eye on** (a printer, a camera, a server) can be added as *watched devices*: on **Discovery**, select the hosts and press **Watch**, or use **Devices → Watched → Watch a Device**. They are only pinged, need no credential, and are listed apart from your network gear. Each has a History tab (with response time per hour) and an availability summary, by month too; turn on **Alert when offline** for the ones that matter, and pick how soon (as soon as it is offline, after 15 minutes, ...) on the device page.

**Alerts** lists open problems: devices offline, configs out of sync with Central, failed backups or syncs. They close by themselves when the condition clears; admins tune each rule under **Settings → Alerts**. To get them by email or in Slack/Teams, an admin adds a channel under **Settings → Notifications** and presses **Test** (for email, set up **Email server** at the top of that tab first; Gmail needs an app password). **Also send cloud alarms** adds the clouds' own alarms, e.g. Central's Port Flap. A burst (a site losing power) arrives as the first five one by one, then a digest a minute.

## 7. Add your team

**Users → Add user** (admins only). Roles:

- **viewer**: sees inventory, status and backup history.
- **operator**: also adds devices and credentials, and runs discovery, backups and tests.
- **admin**: also manages users, cloud integrations and the Git mirror.

There's no self-signup and no "forgot password": an admin resets passwords on the **Users** page.

## When something doesn't work

[`SUPPORT.md` → Reporting a problem](SUPPORT.md#reporting-a-problem) lists what to send. Every setting is in [`CONFIGURATION.md`](CONFIGURATION.md).
