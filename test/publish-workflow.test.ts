// SECREM-02 5.3 — FUA-SDK-MKT-02.
//
// The publish workflow carried `continue-on-error: true` on the test
// step, so a tag push shipped the package to the registry even with
// the audit-mandated security tripwires red. The security tests only
// have teeth if a failure blocks publish — assert the escape hatch
// stays gone.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const workflow = readFileSync(
  join(here, '..', '.github', 'workflows', 'publish.yml'),
  'utf8',
);

describe('publish workflow gates on tests (FUA-SDK-MKT-02)', () => {
  test('TRIPWIRE: no continue-on-error key anywhere in publish.yml', () => {
    // Match the YAML key (any value), not prose in comments warning
    // against it.
    expect(workflow).not.toMatch(/^\s*continue-on-error\s*:/m);
  });

  test('the test step still runs before publish', () => {
    const testIdx = workflow.indexOf('npm test');
    const publishIdx = workflow.indexOf('npm publish');
    expect(testIdx).toBeGreaterThan(-1);
    expect(publishIdx).toBeGreaterThan(-1);
    expect(testIdx).toBeLessThan(publishIdx);
  });
});

// The v0.2.0 tag push reached `npm publish` and npmjs answered E404 on the PUT:
// the stored NPM_TOKEN no longer had publish rights, so 0.2.0 never shipped.
// The org publishes @citratelabs/sdk through npm trusted publishing (OIDC,
// PBA-L6-004); this workflow moves to the same path. No long-lived npm token
// lives in GitHub, npm mints a per-run credential, and provenance is signed.
describe('publish workflow uses npm trusted publishing (OIDC)', () => {
  const lines = workflow
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

  test('no stored npm token is read or required', () => {
    expect(lines).not.toMatch(/secrets\.NPM_TOKEN/);
    expect(lines).not.toMatch(/NODE_AUTH_TOKEN/);
  });

  test('setup-node does not write a registry-url token placeholder', () => {
    expect(lines).not.toMatch(/registry-url\s*:/);
  });

  test('the publish job can mint an OIDC token', () => {
    expect(lines).toMatch(/^\s*id-token\s*:\s*write\s*$/m);
  });

  test('npm is new enough for trusted publishing (>= 11.5.1) before publish', () => {
    const m = lines.match(/npm install -g npm@(\d+)\.(\d+)\.(\d+)/);
    expect(m).not.toBeNull();
    const [maj, min, pat] = (m as RegExpMatchArray).slice(1).map(Number);
    const ok = maj > 11 || (maj === 11 && (min > 5 || (min === 5 && pat >= 1)));
    expect(ok).toBe(true);
    expect(lines.indexOf('npm install -g npm@')).toBeLessThan(lines.indexOf('npm publish'));
  });

  test('publish asks for provenance explicitly', () => {
    expect(lines).toMatch(/npm publish[^\n]*--provenance/);
  });

  test('a re-run on an already-published version skips instead of failing', () => {
    const viewIdx = lines.indexOf('npm view "$NAME@$VER" version');
    expect(viewIdx).toBeGreaterThan(-1);
    expect(viewIdx).toBeLessThan(lines.indexOf('npm publish'));
  });

  test('the tag/version match and dist-tag allowlist still gate publish', () => {
    expect(lines).toMatch(/TAG_VERSION="\$\{GITHUB_REF#refs\/tags\/v\}"/);
    expect(lines).toMatch(/\^\(latest\|next\|beta\|rc\)\$/);
    expect(lines).toMatch(/DIST_TAG:\s*\$\{\{\s*github\.event\.inputs\.tag/);
    expect(lines).not.toMatch(/run:[^\n]*\$\{\{\s*github\.event\.inputs/);
  });
});

describe('npm dist-tag selection', () => {
  test('both tag pushes and blank dispatches leave the default to the version guard', () => {
    expect(workflow).not.toMatch(/^\s*default:\s*['"]?latest/m);
    expect(workflow).toMatch(/^\s*DIST_TAG:\s*\$\{\{\s*github\.event\.inputs\.tag\s*\}\}\s*$/m);
    expect(workflow).toContain('npm publish --access public --provenance --tag "$DIST_TAG"');
  });

  // Run the workflow's actual Bash selection logic, stopping before any registry command.
  const step = workflow.slice(workflow.indexOf('- name: Publish to npm'));
  const guard = step.match(/run: \|\n([\s\S]*?)\n\s*if npm view /)?.[1];
  test.each([
    ['0.3.0-rc.1', '', 'rc'],
    ['0.3.0-rc', '', 'rc'],
    ['0.3.0-rc.2+build-7', '', 'rc'],
    ['0.3.0-beta.1', '', 'next'],
    ['0.3.0-alpha+build-rc.1', '', 'next'],
    ['0.3.0-rcpreview', '', 'next'],
    ['0.3.0-beta.2', 'rc', 'rc'],
    ['0.3.0', '', 'latest'],
    ['0.3.0+build-7', '', 'latest'],
    ['0.3.0', 'latest', 'latest'],
    ['0.3.0', 'rc', 'rc'],
    ['0.3.0-rc.1', 'next', 'next'],
    ['0.3.0-rc.1', 'beta', 'beta'],
    ['0.3.0-rc.1', 'rc', 'rc'],
    ['0.3.0-rc.1', 'latest', null],
    ['0.3.0-alpha.2+build.7', 'latest', null],
    ['0.3.0-beta', 'latest', null],
    ['0.3.0', 'unsupported', null],
  ])('version %s with input "%s" selects %s', (version, input, expected) => {
    expect(guard).toBeDefined();
    expect(guard).not.toMatch(/\bnpm (view|publish)\b/);
    const cwd = mkdtempSync(join(tmpdir(), 'marketplace-tag-'));
    try {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'tag-test', version }));
      const result = spawnSync('/bin/bash', ['-eu', '-c', guard + '\necho "$DIST_TAG"'], {
        cwd, encoding: 'utf8', env: { PATH: dirname(process.execPath), DIST_TAG: input },
      });
      expect(result.status, result.stderr).toBe(expected === null ? 1 : 0);
      if (expected !== null) expect(result.stdout.trim()).toBe(expected);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('Marketplace release archive', () => {
  const script = join(here, '..', 'scripts', 'pack-release.sh');
  const ci = readFileSync(join(here, '..', '.github', 'workflows', 'ci.yml'), 'utf8');

  test('CI imports and the release job publishes the checked archive', () => {
    expect(ci).toContain('archive=$(bash scripts/pack-release.sh)');
    expect(ci).toContain('tar -xzf "$archive"');
    expect(workflow).toContain('archive=$(bash scripts/pack-release.sh)');
    expect(workflow).toContain('npm publish --access public --provenance --tag "$DIST_TAG" "$archive"');
  });

  test.each([false, true])('checks packed output when source maps are present: %s', (maps) => {
    const cwd = mkdtempSync(join(tmpdir(), 'marketplace-pack-'));
    try {
      writeFileSync(join(cwd, 'package.json'), JSON.stringify({
        name: 'pack-test', version: '1.0.0', files: ['dist'],
        scripts: {
          prepublishOnly: 'node build.cjs',
          prepare: 'node -e "process.exit(2)"',
        },
      }));
      writeFileSync(join(cwd, 'build.cjs'), [
        "const fs = require('node:fs');",
        "fs.mkdirSync('dist');",
        "fs.writeFileSync('dist/index.js', 'export {};');",
        "fs.writeFileSync('dist/index.d.ts', 'export {};');",
        maps ? "fs.writeFileSync('dist/index.d.ts.map', '{}');" : '',
      ].join('\n'));
      const result = spawnSync('bash', [script], {
        cwd, encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: cwd, npm_config_offline: 'true' },
      });
      if (maps) {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('source maps');
      } else {
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe('pack-test-1.0.0.tgz');
      }
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
