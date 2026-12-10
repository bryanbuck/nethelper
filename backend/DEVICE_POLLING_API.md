# Device Polling API

On-demand reads straight from devices, outside any cloud provider. The service is `src/services/device-poller.service.js`. The frontend uses it through `frontend/src/services/device.service.js`, for example on the Firmware Status page.

## Endpoints

| Method | Path | Role | |
|---|---|---|---|
| `GET` | `/api/v1/devices/poll/pollers` | viewer+ | `{ success, pollers: ['firmware', 'system', 'backup', 'login-sessions', 'central-status'] }` |
| `POST` | `/api/v1/devices/poll` | operator+ | Body `{ poller, deviceIds: [uuid, ...] }` |

`POST /devices/poll` polls four devices at a time (each session also waits for the per-device gate, `DEVICE_SESSION_LIMIT`) and answers 200 once the poller exists. Each device succeeds or fails on its own:

```json
{
  "success": true,
  "poller": "firmware",
  "summary": { "total": 2, "successful": 1, "failed": 1 },
  "results": [
    { "deviceId": "…", "success": true, "data": { "primary_version": "ML.10.16.1010" }, "timestamp": "…" },
    { "deviceId": "…", "success": false, "error": "No credentials found for device sw2", "timestamp": "…" }
  ]
}
```

A device fails before its poller runs if it isn't found, has no IP address, or has no linked device credential (`ApiCredential`). A missing `poller` returns 400 with `availablePollers`; an empty `deviceIds` returns 400; an unknown poller name is a server error (500; outside production its message lists the pollers).

## Pollers

| Poller | Platforms | Transport |
|---|---|---|
| `firmware` | Any device with a local transport | `resolveTransport(device, 'poll')`: AOS-CX REST, Junos NETCONF, else SSH `show version` where the matrix lists SSH |
| `system` | Same as firmware | Same as firmware |
| `backup` | AOS-CX switches only | AOS-CX REST |
| `login-sessions` | AOS-CX switches only | AOS-CX REST (`/system/users`) |
| `central-status` | AOS-CX switches only | AOS-CX REST (`system/aruba_central`, then `hpe_anw_central` on 10.15+) |

- A cloud-managed device is never SSHed. If neither CX REST nor NETCONF can reach it, `firmware` and `system` fail with "No local transport can poll …", and its versions come from cloud sync instead.
- Every AOS-CX read runs in one cookie session (`withCxSession`: login, read, logout), because AOS-CX REST refuses HTTP Basic auth and allows only a few sessions per user. See `docs/hardware/AOS_CX_NOTES.md`.
- The CX-only pollers refuse other platforms rather than try a CX login on them. Config backups for every platform go through `config-backup.service.js` `pullConfig()`, not this poller.

### What a poll stores

`firmware` and `system` are the only pollers that write to the device row, and a failed write never fails the poll:

- `Device.firmwareVersion`: the running version, from every transport (AOS-CX `current_version`, NETCONF, the parsed `show version`). Cloud sync and the status refresh write the same column for cloud devices.
- `Device.firmwareImages` (AOS-CX only): `{ primary, secondary, defaultImage, bootedImage, running, source: 'aos-cx-rest', checkedAt }`, built by `utils/firmware-images.js`. The device page's Image Information card shows it.
- Cisco IOS/IOS-XE over SSH (`recordIdentity`): `model`, `serial` and `macAddress` from `show version`, only where the row has none (a serial another row holds is skipped).

`GET /devices/:id` returns `systemPoll` and `imagePoll` (`{ available, reason }`, from `utils/transport-router.js`) so the page knows whether a poll can run and fill the images. Reasons: `cloud-only`, `no-transport`, `no-ip`, `no-credential`, and `unsupported` (a watched device, or for `imagePoll` a platform that reports no boot images).

### Result fields

- **`firmware`**
  - AOS-CX: `booted_image`, `default_image` (`primary`|`secondary`), `current_version` (the running version; AOS-CX has no `current_image`), `primary_version`, `secondary_version`, plus `images` (the stored shape below) and `firmwareVersion`. A live reply is `tests/fixtures/aos-cx-live/firmware.json`.
  - Junos: `transport: 'netconf'`, `primary_version`, `model`, `hostname`.
  - SSH: `transport: 'ssh'`, `raw_version` (the `show version` text), `primary_version` parsed best-effort from it, and on IOS/IOS-XE `model` and `hostname`.
- **`system`**: on AOS-CX `hostname`, `platform_name`, `software_version`, `software_info`, `mgmt_intf_status`, `boot_time`, `timezone`, `contact`, `location`, `description` and more from `/system`; on NETCONF and SSH `transport`, `hostname`, `platform_name` (the model) and `software_version` (SSH adds `raw_version`). On AOS-CX it also reads `/firmware` in the same session (best effort) and returns `firmware_images` (`null` when that read failed).
- **`backup`**:
  - `running_config` and `startup_config`: REST JSON.
  - `running_config_cli`: `show running-config` text. It is best-effort; when it can't be read, `running_config_cli_error` says why.
  - `backed_up_at`.
- **`login-sessions`**: `users`, `session_count`, `polled_at`. Firmware without that resource fails with a hint to use `show users`.
- **`central-status`**: `enabled`, `connectionStatus`, `mode`, `centralManaged` (`true`/`false`/`null` = can't tell), `location`, `source`, `raw`. Connection tests and config backups also run this probe best-effort (`refreshCentralStatus`), and it stores the result on the device as `cloudManagedSource: 'switch-rest'`.

## Adding a poller

Register it in the constructor (`this.registerPoller('name', fn)`). `fn(device, credentials)` receives the device row and the decrypted credential. Route its transport through `resolveTransport`, or refuse platforms it can't serve, as the CX-only pollers do.
