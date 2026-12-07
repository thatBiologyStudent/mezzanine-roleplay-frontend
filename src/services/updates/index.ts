import { platformFetch } from '../platform/http';

/** Where releases are published. Android updates come through Obtainium from the same place. */
export const RELEASE_REPO = 'thatBiologyStudent/mezzanine-roleplay-frontend';
export const RELEASES_PAGE = `https://github.com/${RELEASE_REPO}/releases`;

const DISMISSED_KEY = 'mezzanine.update_dismissed';

export interface ReleaseInfo {
  tag: string;
  version: string;
  name: string;
  url: string;
  prerelease: boolean;
  /** Direct link to the Windows installer, when the release has one. */
  installerUrl?: string;
}

interface GithubRelease {
  tag_name: string;
  name?: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  assets?: Array<{ name: string; browser_download_url: string }>;
}

type Version = { core: [number, number, number]; pre: string };

/** "v0.1.2-alpha.3" → { core: [0,1,2], pre: "alpha.3" }; null when it isn't a version. */
export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(text.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? '' };
}

/** Semver order: 0.1.0-alpha.1 < 0.1.0-alpha.2 < 0.1.0 < 0.1.1. */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (va.core[i] !== vb.core[i]) return va.core[i] - vb.core[i];
  }
  if (va.pre === vb.pre) return 0;
  if (!va.pre) return 1;
  if (!vb.pre) return -1;
  const pa = va.pre.split('.');
  const pb = vb.pre.split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]) ? Number(pa[i]) : NaN;
    const nb = /^\d+$/.test(pb[i]) ? Number(pb[i]) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

/** The newest published release (pre-releases included: every build is alpha for now). */
export function pickLatestRelease(releases: GithubRelease[]): ReleaseInfo | null {
  let best: ReleaseInfo | null = null;
  for (const r of releases) {
    if (r.draft || !parseVersion(r.tag_name)) continue;
    const info: ReleaseInfo = {
      tag: r.tag_name,
      version: r.tag_name.replace(/^v/, ''),
      name: r.name?.trim() || r.tag_name,
      url: r.html_url,
      prerelease: r.prerelease,
      installerUrl: r.assets?.find((a) => /_x64-setup\.exe$/i.test(a.name))?.browser_download_url,
    };
    if (!best || compareVersions(info.version, best.version) > 0) best = info;
  }
  return best;
}

/** The newer release, or null when this build is current or GitHub can't be reached. */
export async function checkForUpdate(currentVersion: string): Promise<ReleaseInfo | null> {
  try {
    const res = await platformFetch(`https://api.github.com/repos/${RELEASE_REPO}/releases?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json' },
      timeoutMs: 15000,
    });
    if (!res.ok) return null;
    const latest = pickLatestRelease((await res.json()) as GithubRelease[]);
    return latest && compareVersions(latest.version, currentVersion) > 0 ? latest : null;
  } catch {
    return null;
  }
}

export function isUpdateDismissed(tag: string): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === tag;
  } catch {
    return false;
  }
}

export function dismissUpdate(tag: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, tag);
  } catch {
    /* storage unavailable: the banner just comes back next start */
  }
}
