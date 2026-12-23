export type ManifestMode = 'production' | 'development'

const ICONS = {
  16: 'icons/icon-16.png',
  32: 'icons/icon-32.png',
  48: 'icons/icon-48.png',
  128: 'icons/icon-128.png',
}

export const buildManifest = (mode: ManifestMode, pkgVersion = '0.1.0') => {
  const isDev = mode === 'development'
  const version = pkgVersion.replace(/-[a-z]+\.(\d+)$/, '.$1')

  return {
    manifest_version: 3,
    name: isDev ? 'QKeep Vault (Dev)' : 'QKeep — Qubic Recovery & Inheritance Vault',
    description:
      'Self-custody recovery and inheritance vault for Qubic: feeless one-click heartbeats, deadline alarms, and commit-reveal heir kits.',
    version,
    version_name: pkgVersion,
    icons: ICONS,
    action: {
      default_title: 'QKeep Vault',
      default_popup: 'popup.html',
      default_icon: ICONS,
    },
    permissions: ['storage', 'alarms', 'notifications'],
    host_permissions: [
      'https://rpc.qubic.org/*',
      'https://api.qubic.org/*',
      'http://127.0.0.1/*',
      'http://localhost/*',
      'https://*/*',
      'http://*/*',
    ],
    background: {
      service_worker: 'assets/background.js',
      type: 'module' as const,
    },
    content_security_policy: {
      extension_pages:
        "script-src 'self'; object-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://rpc.qubic.org https://api.qubic.org http://127.0.0.1:* http://localhost:* https://* http://*",
    },
  }
}
