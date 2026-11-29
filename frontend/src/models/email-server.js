/**
 * The mail server card (Settings → Notifications → Email server): presets
 * that fill in host, port and security, the security modes (values match
 * backend constants/email-server.js SECURITY; parity-tested), and
 * which preset a saved host belongs to.
 */

export const SECURITY_OPTIONS = [
  { value: 'starttls', title: 'STARTTLS', subtitle: 'Usually port 587. Encryption is required.' },
  { value: 'tls', title: 'TLS', subtitle: 'Usually port 465. Encrypted from the first byte.' },
  { value: 'auto', title: 'STARTTLS when offered', subtitle: 'For an internal relay, usually port 25.' }
]

export const EMAIL_PRESETS = {
  gmail: {
    title: 'Gmail / Google Workspace',
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    usernameLabel: 'Gmail address',
    passwordLabel: 'App password',
    hint: 'Gmail takes an app password, not your account password. Turn on 2-Step Verification, then create an app password and paste its 16 letters here. Mail is sent from this address.',
    link: { href: 'https://myaccount.google.com/apppasswords', label: 'Create an app password' }
  },
  microsoft365: {
    title: 'Microsoft 365 / Outlook',
    host: 'smtp.office365.com',
    port: 587,
    security: 'starttls',
    usernameLabel: 'Mailbox address',
    passwordLabel: 'Password',
    hint: 'The mailbox needs Authenticated SMTP turned on (Microsoft 365 admin center → the user → Mail → Manage email apps). With multi-factor sign-in, use an app password.',
    link: { href: 'https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission', label: 'Turn on Authenticated SMTP' }
  },
  custom: {
    title: 'Other mail server or relay',
    host: '',
    port: 587,
    security: 'starttls',
    usernameLabel: 'Username',
    passwordLabel: 'Password',
    hint: 'Leave the username empty for a relay that accepts mail from this server without a login.',
    link: null
  }
}

export const PRESET_ITEMS = Object.entries(EMAIL_PRESETS).map(([value, p]) => ({ value, title: p.title }))

/** The preset a saved host belongs to ('custom' for anything else). */
export function presetFor(host) {
  const h = String(host || '').toLowerCase()
  if (/(^|\.)(gmail|googlemail)\.com$/.test(h)) return 'gmail'
  if (/(^|\.)(office365|outlook)\.com$/.test(h)) return 'microsoft365'
  return 'custom'
}

export function securityLabel(value) {
  return SECURITY_OPTIONS.find((o) => o.value === value)?.title || value
}
