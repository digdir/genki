import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appFileOf, contentTypeOf, portOf, serveApp, waitForApps } from './demo-apps.ts';

const root = mkdtempSync(join(tmpdir(), 'genki-apps-'));
mkdirSync(join(root, 'app', 'assets'), { recursive: true });
writeFileSync(join(root, 'app', 'index.html'), '<div id="root"></div>');
writeFileSync(join(root, 'app', 'assets', 'main.js'), 'export {};');
writeFileSync(join(root, 'secret.txt'), 'outside');
const app = join(root, 'app');

describe('the example data app server', () => {
  it('serves files inside the app folder and index.html for any other page', () => {
    expect(appFileOf(app, '/assets/main.js')).toBe(join(app, 'assets', 'main.js'));
    expect(appFileOf(app, '/')).toBe(join(app, 'index.html'));
    expect(appFileOf(app, '/overview?x=1')).toBe(join(app, 'index.html'));
    expect(appFileOf(app, '/assets/missing.js')).toBeUndefined();
  });

  it('never serves a file outside the app folder', () => {
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%00'])
      expect(appFileOf(app, path)).not.toBe(join(root, 'secret.txt'));
    expect(appFileOf(app, '/..%2fsecret.txt')).toBeUndefined();
    expect(appFileOf(app, '/%E0%A4%A')).toBeUndefined();
  });

  it('names the content type of scripts, styles and pages', () => {
    expect(contentTypeOf('a.js')).toMatch(/^text\/javascript/);
    expect(contentTypeOf('a.css')).toMatch(/^text\/css/);
    expect(contentTypeOf('index.html')).toMatch(/^text\/html/);
    expect(contentTypeOf('a.bin')).toBe('application/octet-stream');
  });

  it('takes only local http addresses for the example apps', () => {
    expect(portOf('http://portal.localhost:5173')).toBe(5173);
    expect(portOf('http://localhost')).toBe(80);
    expect(() => portOf('https://portal.genki-test.digdir.cloud')).toThrow(/not a local http/);
    expect(() => portOf('http://example.com:5173')).toThrow(/not a local http/);
  });

  describe('running', () => {
    let port = 0;
    let close: () => void = () => {};
    beforeAll(async () => {
      const server = await serveApp(app, 0);
      port = (server.address() as AddressInfo).port;
      close = () => server.close();
    });
    afterAll(() => close());

    it('answers pages with index.html, files with their content, and other methods with 404', async () => {
      const page = await fetch(`http://127.0.0.1:${port}/#/overview`);
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toMatch(/text\/html/);
      expect(await page.text()).toContain('id="root"');
      const script = await fetch(`http://127.0.0.1:${port}/assets/main.js`);
      expect(script.headers.get('content-type')).toMatch(/javascript/);
      expect((await fetch(`http://127.0.0.1:${port}/x.js`)).status).toBe(404);
      expect((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status).toBe(404);
    });

    it('waits until the apps answer, and gives up on one that never starts', async () => {
      await expect(waitForApps([`http://portal.localhost:${port}`], 2)).resolves.toBeUndefined();
      const free = await serveApp(app, 0);
      const unused = (free.address() as AddressInfo).port;
      await new Promise((r) => free.close(r));
      await expect(waitForApps([`http://portal.localhost:${unused}`], 0.3)).rejects.toThrow(
        /did not start/,
      );
    });
  });
});
