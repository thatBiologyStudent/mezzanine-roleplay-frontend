/**
 * The net.fetch host rule, ported from Rust so the host enforces exactly what the
 * CSP enforces for direct requests:
 * - manifest.rs `validate_network_host`: declarations are bare hostnames, optionally
 *   `*.`-prefixed; no scheme, path or port; IP literals are refused (only `localhost`
 *   may be declared); `*` and anything under `.localhost` (except plain `localhost`)
 *   are refused — so those can never appear in `granted` and never match here.
 * - protocol.rs `host_source`: `localhost` maps to `http://localhost:* https://localhost:*`;
 *   `*.rest` maps to `https://*.rest`; anything else maps to `https://host`.
 *
 * Matching semantics (CSP host-source rules): scheme must be https, except localhost
 * which allows http too (any port); `*.rest` matches proper subdomains of rest (any
 * depth, not rest itself); a bare host matches exactly. Ports are not restrictable in
 * declarations, so any port matches. IP-literal URL hosts can never match a
 * declaration and are refused outright.
 */

/** IPv4-shaped or IPv6 host (localhost excepted, which is not an IP). */
export function isIpLiteral(host: string): boolean {
  if (host === 'localhost') return false;
  return /^[0-9.]+$/.test(host) || host.includes(':');
}

/** True when the URL's host is allowed by the addon's granted network list. */
export function hostAllowed(url: string, granted: string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || isIpLiteral(host)) return false;
  // Manifest validation refuses these declarations, so they can never be granted;
  // refuse them here too, so a hand-edited registry cannot smuggle them in.
  if (host !== 'localhost' && host.endsWith('.localhost')) return false;
  const scheme = parsed.protocol.toLowerCase();

  for (const entry of granted) {
    const e = entry.trim().toLowerCase();
    if (e === 'localhost') {
      // CSP: http://localhost:* https://localhost:* — dev servers on any port.
      if (host === 'localhost' && (scheme === 'http:' || scheme === 'https:')) return true;
      continue;
    }
    if (scheme !== 'https:') continue;
    if (e.startsWith('*.')) {
      const rest = e.slice(2);
      // Proper subdomains only, any depth; the bare domain does not match.
      if (rest && host.length > rest.length && host.endsWith(`.${rest}`)) return true;
    } else if (host === e) {
      return true;
    }
  }
  return false;
}
