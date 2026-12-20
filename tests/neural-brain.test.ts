import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app';
import { readAndValidateRuntimeConfig } from '../server/config';
import { ensureSchema } from '../server/db';
import {
  HeadlessBrowserSession,
  launchHeadlessBrowser,
  measureLayoutAtViewport,
} from './helpers/cdpBrowser';

const REPO_ROOT = process.cwd();
const DIST_DIR = join(REPO_ROOT, 'dist');
const CAPTURE_DIR = process.env.JOBBEES_CAPTURE_BRAIN_DIR || '';

const BRAIN_VIEWPORTS = [
  { name: '320x740', w: 320, h: 740 },
  { name: '375x812', w: 375, h: 812 },
  { name: '390x844', w: 390, h: 844 },
  { name: '430x932', w: 430, h: 932 },
  { name: '768x1024', w: 768, h: 1024 },
  { name: '1024x768', w: 1024, h: 768 },
  { name: '1280x800', w: 1280, h: 800 },
  { name: '1440x900', w: 1440, h: 900 },
  { name: '1920x1080', w: 1920, h: 1080 },
];

function collectTextFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTextFiles(full));
    else if (/\.(ts|tsx|css|html|js)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Hollow Triangle 3D Anatomical Brain Verification', () => {
  let db: Database;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = '';
  let vaultDir = '';
  let browser: HeadlessBrowserSession;

  beforeAll(async () => {
    expect(existsSync(join(DIST_DIR, 'index.html'))).toBe(true);

    db = new Database(':memory:');
    ensureSchema(db);
    vaultDir = mkdtempSync(join(tmpdir(), 'jobbees-brain-vault-'));
    const app = createApp({
      db,
      resumeVaultDir: vaultDir,
      serveStaticDir: DIST_DIR,
      runtimeConfig: readAndValidateRuntimeConfig({}),
    });

    server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: app.handleRequest,
    });
    baseUrl = `http://127.0.0.1:${server.port}`;

    browser = await launchHeadlessBrowser();
    await browser.cdp.send('Runtime.enable');
  }, 30000);

  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
    db?.close();
    try {
      rmSync(vaultDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  test('Legacy brain plexus lines & old files are deleted and real GLB + attribution + static PNG assets exist', () => {
    expect(existsSync(join(REPO_ROOT, 'src/components/three/AtelierCalibrationCanvas.tsx'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'src/components/three/NeuralBrainCanvas.tsx'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'src/components/three/NeuralBrainShaders.ts'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'src/components/three/brainGeometry.ts'))).toBe(false);

    expect(existsSync(join(REPO_ROOT, 'public/models/brain.glb'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'public/models/ATTRIBUTION.md'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'public/draco/draco_wasm_wrapper.js'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'public/models/brain-static.png'))).toBe(true);

    const hollowSrc = readFileSync(join(REPO_ROOT, 'src/components/three/HollowBrainScene.tsx'), 'utf8');
    expect(hollowSrc).toContain('MeshSurfaceSampler');
    expect(hollowSrc).toContain('GLTFLoader');
    expect(hollowSrc).toContain('InstancedBufferGeometry');
    expect(hollowSrc).not.toContain('LineSegments');
    expect(hollowSrc).not.toContain('LineBasicMaterial');

    const srcFiles = collectTextFiles(join(REPO_ROOT, 'src'));
    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf8');
      expect(content).not.toContain('brainGeometry');
      expect(content).not.toContain('NeuralBrainCanvas');
      expect(content).not.toContain('NeuralBrainShaders');
    }
  });

  test('Single draw call GLB brain scrolls through Scatter -> Form -> Hold -> Exit -> Disperse, reacts to cursor, swaps to static PNG on reduced motion & fits all viewports', async () => {
    await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.cdp.send('Page.navigate', { url: `${baseUrl}/` });

    // Wait up to 8s for Draco + GLB surface sampling to finish
    let loaded = false;
    for (let attempt = 0; attempt < 24; attempt++) {
      await Bun.sleep(350);
      const check = await browser.cdp.send<{
        result: { value: { modelLoaded?: boolean; error?: string | null } | null };
      }>('Runtime.evaluate', {
        returnByValue: true,
        expression: 'window.__jobbeesBrainMetrics || null',
      });
      if (check.result.value?.modelLoaded) {
        loaded = true;
        break;
      }
      if (check.result.value?.error) {
        throw new Error(`Brain load error: ${check.result.value.error}`);
      }
    }
    expect(loaded).toBe(true);

    // Hook error listeners, verify preserved Warm Ivory / Sand website palette, and inspect borderless WebGL vessel
    const initInfo = await browser.cdp.send<{
      result: {
        value: {
          metrics: {
            mode: 'webgl' | 'static-fallback';
            drawCalls: number;
            instanceCount: number;
            progress: number;
            hoverStrength: number;
            modelLoaded: boolean;
            error: string | null;
          };
          heroBg: string;
          pointerEvents: string;
          borderWidth: string;
          ctaClickable: boolean;
        };
      };
    }>('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const vessel = document.querySelector('.neural-stage-vessel');
        const canvas = document.querySelector('canvas.hollow-brain-webgl-canvas');
        const hero = document.querySelector('.hero-section');
        const cta = document.querySelector('.hero-cta-row button');
        return {
          metrics: window.__jobbeesBrainMetrics,
          heroBg: hero ? getComputedStyle(hero).backgroundColor : '',
          pointerEvents: canvas ? getComputedStyle(canvas).pointerEvents : '',
          borderWidth: vessel ? getComputedStyle(vessel).borderTopWidth : '',
          ctaClickable: Boolean(cta && document.elementFromPoint(
            cta.getBoundingClientRect().left + 12,
            cta.getBoundingClientRect().top + 12
          )?.closest('button')),
        };
      })()`,
    });

    expect(initInfo.result.value.metrics.mode).toBe('webgl');
    expect(initInfo.result.value.metrics.drawCalls).toBe(1);
    expect(initInfo.result.value.metrics.instanceCount).toBeGreaterThanOrEqual(25000);
    expect(initInfo.result.value.heroBg).toBe('rgb(245, 240, 229)'); // Warm Ivory #F5F0E5 preserved
    expect(initInfo.result.value.pointerEvents).toBe('none');
    expect(initInfo.result.value.borderWidth).toBe('0px');
    expect(initInfo.result.value.ctaClickable).toBe(true);

    if (CAPTURE_DIR) {
      mkdirSync(CAPTURE_DIR, { recursive: true });
      const heroShot = await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(CAPTURE_DIR, 'hero_ivory_preserved.png'), Buffer.from(heroShot.data, 'base64'));
    }

    // Verify all 5 scroll phases across #neural-atelier (0%, 25%, 50%, 75%, 100%) + capture frames
    const pcts = [0, 0.25, 0.5, 0.75, 1.0];
    const progressObserved: number[] = [];
    for (const pct of pcts) {
      await browser.cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const sec = document.querySelector('#neural-atelier');
          if (sec) {
            const absTop = sec.getBoundingClientRect().top + window.scrollY;
            const vh = window.innerHeight;
            const startY = absTop + sec.offsetHeight * 0.5 - vh * 1.25;
            const endY = absTop + sec.offsetHeight * 0.5 + vh * 0.25;
            const targetScroll = Math.max(0, Math.round(startY + (endY - startY) * ${pct}));
            window.scrollTo({ top: targetScroll, behavior: 'instant' });
            window.dispatchEvent(new Event('scroll'));
          }
        })()`,
      });
      await Bun.sleep(1350);
      const st = await browser.cdp.send<{ result: { value: { progress: number } } }>('Runtime.evaluate', {
        returnByValue: true,
        expression: 'window.__jobbeesBrainMetrics',
      });
      progressObserved.push(st.result.value.progress);
      if (CAPTURE_DIR) {
        mkdirSync(CAPTURE_DIR, { recursive: true });
        const shot = await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
        writeFileSync(
          join(CAPTURE_DIR, `scroll_${Math.round(pct * 100)}pct.png`),
          Buffer.from(shot.data, 'base64')
        );
      }
    }

    expect(progressObserved[0]).toBeLessThan(0.05);
    expect(progressObserved[1]).toBeGreaterThan(0.18);
    expect(progressObserved[1]).toBeLessThan(0.32);
    expect(progressObserved[2]).toBeGreaterThan(0.42);
    expect(progressObserved[2]).toBeLessThan(0.58);
    expect(progressObserved[3]).toBeGreaterThan(0.68);
    expect(progressObserved[3]).toBeLessThan(0.84);
    expect(progressObserved[4]).toBeGreaterThan(0.95);

    // Scroll back up to 50% (#neural-atelier centered) and test cursor disturbance + leave decay
    await browser.cdp.send('Runtime.evaluate', {
      expression: `(() => {
        document.querySelector('#neural-atelier')?.scrollIntoView({ behavior: 'instant', block: 'center' });
        window.dispatchEvent(new Event('scroll'));
      })()`,
    });
    await Bun.sleep(1350);

    const idleShot = (await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data;

    const vesselCenter = await browser.cdp.send<{ result: { value: { x: number; y: number } } }>(
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: `(() => {
          const r = document.querySelector('.neural-stage-vessel').getBoundingClientRect();
          return { x: Math.round(r.left + r.width * 0.58), y: Math.round(r.top + r.height * 0.56) };
        })()`,
      }
    );

    await browser.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: vesselCenter.result.value.x,
      y: vesselCenter.result.value.y,
    });
    await Bun.sleep(600);

    const activeHover = await browser.cdp.send<{ result: { value: { hoverStrength: number } } }>(
      'Runtime.evaluate',
      { returnByValue: true, expression: 'window.__jobbeesBrainMetrics' }
    );
    expect(activeHover.result.value.hoverStrength).toBeGreaterThan(0.65);

    const cursorShot = (await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data;
    expect(cursorShot).not.toBe(idleShot);
    if (CAPTURE_DIR) {
      writeFileSync(join(CAPTURE_DIR, 'scroll_50pct_cursor.png'), Buffer.from(cursorShot, 'base64'));
    }

    await browser.cdp.send('Runtime.evaluate', {
      expression: `document.dispatchEvent(new MouseEvent('mouseleave')); window.dispatchEvent(new Event('blur'));`,
    });
    await Bun.sleep(1350);
    const decayedHover = await browser.cdp.send<{ result: { value: { hoverStrength: number } } }>(
      'Runtime.evaluate',
      { returnByValue: true, expression: 'window.__jobbeesBrainMetrics' }
    );
    expect(decayedHover.result.value.hoverStrength).toBeLessThan(0.2);

    // Check mobile halves instance count
    await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 375,
      height: 812,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await browser.cdp.send('Page.navigate', { url: `${baseUrl}/` });
    let mobileStats: { instanceCount: number; drawCalls: number; modelLoaded?: boolean } | null = null;
    for (let attempt = 0; attempt < 24; attempt++) {
      await Bun.sleep(350);
      const res = await browser.cdp.send<{
        result: { value: { instanceCount: number; drawCalls: number; modelLoaded?: boolean } | null };
      }>('Runtime.evaluate', {
        returnByValue: true,
        expression: 'window.__jobbeesBrainMetrics || null',
      });
      if (res.result.value?.modelLoaded) {
        mobileStats = res.result.value;
        break;
      }
    }
    expect(mobileStats).not.toBeNull();
    expect(mobileStats!.drawCalls).toBe(1);
    expect(mobileStats!.instanceCount).toBeLessThanOrEqual(17000);
    if (CAPTURE_DIR) {
      await browser.cdp.send('Runtime.evaluate', {
        expression: `(() => {
          document.querySelector('.neural-stage-vessel')?.scrollIntoView({ behavior: 'instant', block: 'center' });
          window.dispatchEvent(new Event('scroll'));
        })()`,
      });
      await Bun.sleep(1350);
      const mobShot = await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(CAPTURE_DIR, 'mobile_375_50pct.png'), Buffer.from(mobShot.data, 'base64'));
    }

    // Check reduced-motion static PNG fallback
    await browser.cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });
    await browser.cdp.send('Page.navigate', { url: `${baseUrl}/` });
    await Bun.sleep(800);

    const staticCheck = await browser.cdp.send<{
      result: { value: { mode: string; imgLoaded: boolean; naturalW: number } };
    }>('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const img = document.querySelector('img.neural-brain-static-img');
        return {
          mode: window.__jobbeesBrainMetrics?.mode || '',
          imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
          naturalW: img ? img.naturalWidth : 0,
        };
      })()`,
    });
    expect(staticCheck.result.value.mode).toBe('static-fallback');
    expect(staticCheck.result.value.imgLoaded).toBe(true);
    expect(staticCheck.result.value.naturalW).toBeGreaterThan(200);

    const reducedA = (await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data;
    await Bun.sleep(400);
    const reducedB = (await browser.cdp.send<{ data: string }>('Page.captureScreenshot', { format: 'png' })).data;
    expect(reducedA).toBe(reducedB);

    await browser.cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    });

    // Responsive overflow check across all 9 required viewports
    for (const vp of BRAIN_VIEWPORTS) {
      const m = await measureLayoutAtViewport(browser.cdp, vp.w, vp.h);
      expect(
        { viewport: vp.name, overflowPx: m.overflowPx, offenders: m.offenders },
        `Maison overflow at ${vp.name}`
      ).toEqual({ viewport: vp.name, overflowPx: 0, offenders: [] });
    }
  }, 90000);
});
