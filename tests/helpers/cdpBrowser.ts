import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

export function findHeadlessChromium(): string | null {
  for (const candidate of CHROME_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  constructor(wsUrl: string) {
    this.ws = new WebSocket(wsUrl);
  }

  async connect(): Promise<void> {
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener('open', () => res(), { once: true });
      this.ws.addEventListener(
        'error',
        (e) => rej(new Error(`CDP WebSocket error: ${String(e)}`)),
        { once: true }
      );
    });
    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(String(evt.data)) as {
        id?: number;
        method?: string;
        params?: Record<string, unknown>;
        result?: unknown;
        error?: { message?: string };
      };
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || 'CDP error'));
        else res(msg.result);
      } else if (msg.method) {
        const subs = this.listeners.get(msg.method);
        if (subs) {
          for (const cb of subs) cb(msg.params || {});
        }
      }
    });
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(handler);
    return () => set?.delete(handler);
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((res, rej) => {
      this.pending.set(id, {
        resolve: res as (v: unknown) => void,
        reject: rej,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    try {
      this.ws.close();
    } catch {
      // Ignore close errors
    }
  }
}

export interface HeadlessBrowserSession {
  cdp: CdpClient;
  close: () => Promise<void>;
}

export async function launchHeadlessBrowser(): Promise<HeadlessBrowserSession> {
  const exe = findHeadlessChromium();
  if (!exe) {
    throw new Error('No headless Chromium/Edge executable installed on this host.');
  }
  const userDataDir = mkdtempSync(join(tmpdir(), 'jobbees-cdp-test-'));
  const proc = Bun.spawn(
    [
      exe,
      '--headless=new',
      '--no-sandbox',
      '--remote-debugging-port=0',
      '--enable-unsafe-swiftshader',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    {
      stdout: 'ignore',
      stderr: 'ignore',
    }
  );

  const activePortPath = join(userDataDir, 'DevToolsActivePort');
  let port = '';
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (existsSync(activePortPath)) {
      const firstLine = readFileSync(activePortPath, 'utf8').trim().split(/\r?\n/)[0]?.trim();
      if (firstLine && /^\d+$/.test(firstLine)) {
        port = firstLine;
        break;
      }
    }
    await Bun.sleep(80);
  }
  if (!port) {
    proc.kill();
    throw new Error('Timed out waiting for Chromium DevToolsActivePort.');
  }

  const targetsRes = await fetch(`http://127.0.0.1:${port}/json/list`);
  const targets = (await targetsRes.json()) as Array<{
    type: string;
    webSocketDebuggerUrl: string;
  }>;
  const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
  if (!pageTarget?.webSocketDebuggerUrl) {
    proc.kill();
    throw new Error('No page debug target found.');
  }

  const cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Network.enable');
  await cdp.send('Runtime.enable');

  return {
    cdp,
    close: async () => {
      cdp.close();
      try {
        proc.kill();
      } catch {
        // Ignore kill error
      }
      await Bun.sleep(100);
      try {
        rmSync(userDataDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup
      }
    },
  };
}

export interface ViewportOverflowOffender {
  tag: string;
  id: string;
  cls: string;
  right: number;
  left: number;
  width: number;
  text: string;
}

export interface ViewportAuditResult {
  docScrollWidth: number;
  docClientWidth: number;
  overflowPx: number;
  maxVisibleRight: number;
  minVisibleLeft: number;
  offenders: ViewportOverflowOffender[];
}

export async function measureLayoutAtViewport(
  cdp: CdpClient,
  width: number,
  height: number,
  deviceScaleFactor = 1
): Promise<ViewportAuditResult> {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor,
    mobile: width <= 768,
  });

  const res = await cdp.send<{ result: { value: ViewportAuditResult } }>('Runtime.evaluate', {
    returnByValue: true,
    awaitPromise: true,
    expression: `new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
        const clientW = document.documentElement.clientWidth;
        const docScrollW = document.documentElement.scrollWidth;
        const offenders = [];
        let maxVisibleRight = clientW;
        let minVisibleLeft = 0;

        const isInsideBoundedScroller = (el) => {
          let p = el.parentElement;
          while (p && p !== document.body && p !== document.documentElement) {
            const st = getComputedStyle(p);
            if ((st.overflowX === 'auto' || st.overflowX === 'scroll') && p.getBoundingClientRect().right <= clientW + 1.5 && p.getBoundingClientRect().left >= -1.5) {
              return true;
            }
            p = p.parentElement;
          }
          return false;
        };

        for (const el of document.querySelectorAll('*')) {
          const st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden') continue;
          // Skip hidden native popover or hidden disclosure panels
          if (el.closest('[popover]:not(:popover-open)')) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.right > clientW + 1.5 || r.left < -1.5) {
            if (isInsideBoundedScroller(el)) continue;
            if (r.right > maxVisibleRight) maxVisibleRight = Math.round(r.right);
            if (r.left < minVisibleLeft) minVisibleLeft = Math.round(r.left);
            if (offenders.length < 15) {
              offenders.push({
                tag: el.tagName.toLowerCase(),
                id: el.id || '',
                cls: typeof el.className === 'string' ? el.className.slice(0, 70) : '',
                right: Math.round(r.right),
                left: Math.round(r.left),
                width: Math.round(r.width),
                text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 45),
              });
            }
          }
        }

        resolve({
          docScrollWidth: docScrollW,
          docClientWidth: clientW,
          overflowPx: Math.max(docScrollW - clientW, maxVisibleRight - clientW, minVisibleLeft < 0 ? -minVisibleLeft : 0),
          maxVisibleRight,
          minVisibleLeft,
          offenders,
        });
      }, 40)));
    })`,
  });

  return res.result.value;
}
