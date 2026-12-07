import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, parseVersion, pickLatestRelease } from './index';

test('versions compare by semver, pre-releases before the release', () => {
  assert.ok(compareVersions('0.1.1', '0.1.0') > 0);
  assert.ok(compareVersions('v0.2.0', '0.1.9') > 0);
  assert.ok(compareVersions('0.1.0-alpha.2', '0.1.0-alpha.1') > 0);
  assert.ok(compareVersions('0.1.0-alpha.10', '0.1.0-alpha.9') > 0);
  assert.ok(compareVersions('0.1.0', '0.1.0-alpha.3') > 0);
  assert.ok(compareVersions('0.1.0-beta', '0.1.0-alpha.5') > 0);
  assert.equal(compareVersions('v0.1.0', '0.1.0'), 0);
  assert.equal(parseVersion('nightly'), null);
});

test('latest release skips drafts and non-version tags', () => {
  const r = (tag: string, extra: Partial<{ draft: boolean; prerelease: boolean }> = {}) => ({
    tag_name: tag,
    name: tag,
    html_url: `https://x/${tag}`,
    draft: false,
    prerelease: true,
    ...extra,
  });
  const latest = pickLatestRelease([r('v0.1.0-alpha.1'), r('v0.1.2-alpha.1', { draft: true }), r('v0.1.1-alpha.1'), r('nightly')]);
  assert.equal(latest?.tag, 'v0.1.1-alpha.1');
  assert.equal(pickLatestRelease([]), null);
});

test('the Windows installer link comes from the release assets', () => {
  const latest = pickLatestRelease([
    {
      tag_name: 'v0.1.2',
      name: 'x',
      html_url: 'https://x',
      draft: false,
      prerelease: true,
      assets: [
        { name: 'Mezzanine_0.1.2_x64.msi', browser_download_url: 'https://dl/msi' },
        { name: 'Mezzanine_0.1.2_x64-setup.exe', browser_download_url: 'https://dl/exe' },
      ],
    },
  ]);
  assert.equal(latest?.installerUrl, 'https://dl/exe');
});
