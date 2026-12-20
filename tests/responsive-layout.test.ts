import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app';
import { SESSION_COOKIE_NAME } from '../server/authz';
import { readAndValidateRuntimeConfig } from '../server/config';
import { createUserRecord, ensureSchema } from '../server/db';
import { DELEGATION_CONSENT_VERSION } from '../shared/consent';
import { buildRealPdf } from './pdf-fixture-builder';
import {
  HeadlessBrowserSession,
  launchHeadlessBrowser,
  measureLayoutAtViewport,
} from './helpers/cdpBrowser';

const REPO_ROOT = process.cwd();
const DIST_DIR = join(REPO_ROOT, 'dist');
const CAPTURE_DIR = process.env.JOBBEES_CAPTURE_AFTER_DIR || '';

const REQUIRED_VIEWPORTS: Array<{ name: string; w: number; h: number; dsf?: number }> = [
  { name: '320x740', w: 320, h: 740 },
  { name: '360x780', w: 360, h: 780 },
  { name: '375x812', w: 375, h: 812 },
  { name: '390x844', w: 390, h: 844 },
  { name: '414x896', w: 414, h: 896 },
  { name: '430x932', w: 430, h: 932 },
  { name: '600x960', w: 600, h: 960 },
  { name: '768x1024', w: 768, h: 1024 },
  { name: '820x1180', w: 820, h: 1180 },
  { name: '912x1368', w: 912, h: 1368 },
  { name: '1024x768', w: 1024, h: 768 },
  { name: '1280x800', w: 1280, h: 800 },
  { name: '1366x768', w: 1366, h: 768 },
  { name: '1440x900', w: 1440, h: 900 },
  { name: '1600x900', w: 1600, h: 900 },
  { name: '1920x1080', w: 1920, h: 1080 },
  { name: '667x375-landscape', w: 667, h: 375 },
  { name: '844x390-landscape', w: 844, h: 390 },
  { name: '400%-zoom-reflow-320', w: 320, h: 256, dsf: 4 },
];

const CORE_AUDIT_VIEWPORTS = REQUIRED_VIEWPORTS.filter((v) =>
  ['320x740', '414x896', '768x1024', '1024x768', '1280x800', '1440x900'].includes(v.name)
);

describe('Finding 6: Responsive Layout, Reflow & Zero Horizontal Overflow Audit', () => {
  let db: Database;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl = '';
  let vaultDir = '';
  let browser: HeadlessBrowserSession;

  let custCookie = '';
  let specCookie = '';
  let adminCookie = '';

  async function maybeSaveShot(name: string) {
    if (!CAPTURE_DIR) return;
    mkdirSync(CAPTURE_DIR, { recursive: true });
    const shot = await browser.cdp.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
    });
    writeFileSync(join(CAPTURE_DIR, name), Buffer.from(shot.data, 'base64'));
  }

  async function setSession(cookieValue: string) {
    await browser.cdp.send('Network.clearBrowserCookies');
    if (!cookieValue) return;
    await browser.cdp.send('Network.setCookie', {
      name: SESSION_COOKIE_NAME,
      value: encodeURIComponent(cookieValue),
      url: baseUrl,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    });
  }

  async function navigate(path: string) {
    await browser.cdp.send('Page.navigate', { url: `${baseUrl}${path}` });
    await Bun.sleep(650);
  }

  async function clickByText(text: string) {
    await browser.cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const el = [...document.querySelectorAll('button, [role="tab"], a')].find(
          (n) => n.textContent && n.textContent.includes(${JSON.stringify(text)})
        );
        if (el) el.click();
      })()`,
    });
    await Bun.sleep(320);
  }

  beforeAll(async () => {
    expect(existsSync(join(DIST_DIR, 'index.html'))).toBe(true);

    db = new Database(':memory:');
    ensureSchema(db);
    vaultDir = mkdtempSync(join(tmpdir(), 'jobbees-resp-vault-'));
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

    await createUserRecord(db, {
      fullName: 'Aarav Mehta-Chatterjee',
      email: 'aarav.resp@example.test',
      password: 'RespUser!2026',
      role: 'customer',
      region: 'IN',
      plan: 'concierge-30',
    });
    const specUser = await createUserRecord(db, {
      fullName: 'Ananya Deshmukh-Kulkarni',
      email: 'ananya.resp@example.test',
      password: 'RespSpec!2026',
      role: 'specialist',
      region: 'IN',
      plan: 'pro',
    });
    await createUserRecord(db, {
      fullName: 'Vikramaditya Subramanian',
      email: 'vikram.resp@example.test',
      password: 'RespAdmin!2026',
      role: 'admin',
      region: 'IN',
      plan: 'concierge-60',
    });

    async function apiLogin(email: string, password: string) {
      const res = await app.handleRequest(
        new Request(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        })
      );
      const setCookie = res.headers.get('set-cookie') || '';
      const m = setCookie.match(new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`));
      const data = (await res.json()) as { csrfToken: string };
      return {
        rawToken: m ? decodeURIComponent(m[1]) : '',
        cookieHeader: m ? `${SESSION_COOKIE_NAME}=${m[1]}` : '',
        csrfToken: data.csrfToken,
      };
    }

    const cust = await apiLogin('aarav.resp@example.test', 'RespUser!2026');
    const spec = await apiLogin('ananya.resp@example.test', 'RespSpec!2026');
    const admin = await apiLogin('vikram.resp@example.test', 'RespAdmin!2026');
    custCookie = cust.rawToken;
    specCookie = spec.rawToken;
    adminCookie = admin.rawToken;

    // Upload real PDF resume
    const pdf = buildRealPdf([
      {
        lines: [
          { text: 'Aarav Mehta-Chatterjee | Bengaluru, India | aarav.resp@example.test' },
          { text: 'SUMMARY' },
          { text: 'Principal Distributed Systems & Platform Architect building Kubernetes, Go, Kafka platforms.' },
          { text: 'SKILLS' },
          { text: 'TypeScript, Go, Python, React, PostgreSQL, Kubernetes, Terraform, AWS' },
          { text: 'EXPERIENCE' },
          { text: 'Staff Platform Engineer, Razorpay Financial Systems (Mar 2021 - Present)' },
          { text: 'EDUCATION' },
          { text: 'B.Tech Computer Science, NIT Surathkal, 2018' },
        ],
      },
    ]);
    const form = new FormData();
    form.append('file', new File([new Uint8Array(pdf)], 'aarav_principal_architecture_dossier_v4.pdf', { type: 'application/pdf' }));
    await app.handleRequest(
      new Request(`${baseUrl}/api/profile/resume`, {
        method: 'POST',
        headers: { Cookie: cust.cookieHeader, 'X-CSRF-Token': cust.csrfToken },
        body: form,
      })
    );

    // Create job, approve independently, delegate with explicit consent, assign & submit specialist fulfillment
    const jobRes = await app.handleRequest(
      new Request(`${baseUrl}/api/jobs`, {
        method: 'POST',
        headers: {
          Cookie: cust.cookieHeader,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Principal Staff Distributed Infrastructure & Reliability Architect (Multi-Cloud FinOps)',
          company: 'CRED Enterprise Financial Infrastructure Labs Pvt Ltd',
          location: 'Bengaluru / Hybrid International',
          sourceUrl:
            'https://careers.cred-infrastructure-enterprise.example.com/positions/principal-staff-distributed-architecture-2026-091823',
          description:
            'Strict requirements: 5 years experience in Go, TypeScript, PostgreSQL, Kubernetes, Terraform, AWS. Preferred: React, Python. Lead multi-region settlement clusters.',
        }),
      })
    );
    const jobId = String(((await jobRes.json()) as { job: { id: string } }).job.id);

    await app.handleRequest(
      new Request(`${baseUrl}/api/jobs/${jobId}/approve`, {
        method: 'PATCH',
        headers: {
          Cookie: cust.cookieHeader,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ approved: true }),
      })
    );

    const delRes = await app.handleRequest(
      new Request(`${baseUrl}/api/jobs/${jobId}/delegate`, {
        method: 'POST',
        headers: {
          Cookie: cust.cookieHeader,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          delegationConsent: true,
          consentVersion: DELEGATION_CONSENT_VERSION,
          consentJobId: jobId,
        }),
      })
    );
    const delJson = (await delRes.json()) as {
      task?: { id: string };
      specialistTask?: { id: string };
      error?: string;
    };
    expect(delRes.status).toBe(201);
    const taskId =
      delJson.task?.id ??
      delJson.specialistTask?.id ??
      (
        db.query('SELECT id FROM specialist_tasks WHERE job_id = ?').get(jobId) as {
          id: string;
        }
      ).id;

    // Assign task to Ananya explicitly & log an initial submission record so Specialist Desk & Client submission history are richly populated
    await app.handleRequest(
      new Request(`${baseUrl}/api/admin/tasks/${taskId}/assign`, {
        method: 'PATCH',
        headers: {
          Cookie: admin.cookieHeader,
          'X-CSRF-Token': admin.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ assignedSpecialistId: specUser.id }),
      })
    );

    await app.handleRequest(
      new Request(`${baseUrl}/api/specialist/tasks/${taskId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: spec.cookieHeader,
          'X-CSRF-Token': spec.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          portalReference: 'CRED-CAREERS-2026-991042-PRINCIPAL-DIST',
          channel: 'Direct Employer Portal',
          submittedContent: 'Tailored v1.0 resume + cover letter bundle uploaded with zero portal credentials stored.',
          hoursLogged: 1.5,
        }),
      })
    );

    // Populate Consultation & Support Ticket
    const availRes = await app.handleRequest(
      new Request(`${baseUrl}/api/consultations/availability`, {
        headers: { Cookie: cust.cookieHeader },
      })
    );
    const avail = (await availRes.json()) as { slots?: Array<{ id: string }> };
    if (avail.slots?.[0]) {
      await app.handleRequest(
        new Request(`${baseUrl}/api/consultations`, {
          method: 'POST',
          headers: {
            Cookie: cust.cookieHeader,
            'X-CSRF-Token': cust.csrfToken,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ serviceId: 'svc-mock', slotId: avail.slots[0].id }),
        })
      );
    }

    await app.handleRequest(
      new Request(`${baseUrl}/api/support/tickets`, {
        method: 'POST',
        headers: {
          Cookie: cust.cookieHeader,
          'X-CSRF-Token': cust.csrfToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          subject: 'Verify international sponsorship documentation for Singapore and UK FinOps engineering roles',
          category: 'Specialist Execution',
          priority: 'High',
          message: 'Please attach the portal confirmation receipt ID in client tracker once uploaded.',
        }),
      })
    );

    browser = await launchHeadlessBrowser();
  }, 30000);

  afterAll(async () => {
    await browser?.close();
    server?.stop(true);
    db?.close();
    try {
      rmSync(vaultDir, { recursive: true, force: true });
    } catch {
      // Ignore
    }
  });

  test('Public Maison has zero horizontal overflow across all 19 viewports including 400% zoom and no hidden body clipping', async () => {
    await setSession('');
    await navigate('/');

    const bodyOverflowCheck = await browser.cdp.send<{ result: { value: string } }>(
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: 'getComputedStyle(document.body).overflowX',
      }
    );
    expect(['visible', 'initial']).toContain(bodyOverflowCheck.result.value);

    for (const vp of REQUIRED_VIEWPORTS) {
      const m = await measureLayoutAtViewport(browser.cdp, vp.w, vp.h, vp.dsf ?? 1);
      expect(
        { viewport: vp.name, overflowPx: m.overflowPx, offenders: m.offenders },
        `Public Maison overflow at ${vp.name}`
      ).toEqual({ viewport: vp.name, overflowPx: 0, offenders: [] });
      if (vp.name === '320x740') await maybeSaveShot('after_maison_320.png');
      if (vp.name === '1024x768') await maybeSaveShot('after_maison_1024.png');
    }
  }, 45000);

  test('Client Atelier all 5 tabs fit within viewport across mobile, tablet, 1024px, 1280px, desktop & 400% zoom', async () => {
    await setSession(custCookie);
    await navigate('/client-atelier');

    const tabs = [
      { title: 'Overview & Reports', vps: CORE_AUDIT_VIEWPORTS, shot: 'after_atelier_overview_320.png' },
      { title: 'Profile, Resume & Roadmap', vps: CORE_AUDIT_VIEWPORTS, shot: 'after_atelier_intelligence_320.png' },
      { title: 'Jobs, Tailoring & Tracker', vps: REQUIRED_VIEWPORTS, shot: 'after_atelier_opportunities_320.png' },
      { title: 'Interview Studio', vps: REQUIRED_VIEWPORTS, shot: 'after_atelier_interview_320.png' },
      { title: 'Concierge, Billing & Support', vps: CORE_AUDIT_VIEWPORTS, shot: 'after_atelier_concierge_320.png' },
    ];

    for (const tab of tabs) {
      await clickByText(tab.title);
      for (const vp of tab.vps) {
        const m = await measureLayoutAtViewport(browser.cdp, vp.w, vp.h, vp.dsf ?? 1);
        expect(
          { tab: tab.title, viewport: vp.name, overflowPx: m.overflowPx, offenders: m.offenders },
          `Atelier "${tab.title}" overflow at ${vp.name}`
        ).toEqual({ tab: tab.title, viewport: vp.name, overflowPx: 0, offenders: [] });
        if (vp.name === '320x740') await maybeSaveShot(tab.shot);
      }
    }
  }, 60000);

  test('Populated Specialist Desk has zero horizontal overflow across all 19 viewports (320px through 1920px + 400% zoom)', async () => {
    await setSession(specCookie);
    await navigate('/specialist-desk');

    const taskCountCheck = await browser.cdp.send<{ result: { value: string } }>(
      'Runtime.evaluate',
      {
        returnByValue: true,
        expression: 'document.body.innerText',
      }
    );
    expect(taskCountCheck.result.value).toContain('CRED Enterprise Financial Infrastructure Labs Pvt Ltd');

    for (const vp of REQUIRED_VIEWPORTS) {
      const m = await measureLayoutAtViewport(browser.cdp, vp.w, vp.h, vp.dsf ?? 1);
      expect(
        { viewport: vp.name, overflowPx: m.overflowPx, offenders: m.offenders },
        `Specialist Desk overflow at ${vp.name}`
      ).toEqual({ viewport: vp.name, overflowPx: 0, offenders: [] });
      if (vp.name === '320x740') await maybeSaveShot('after_specialist_320.png');
      if (vp.name === '1024x768') await maybeSaveShot('after_specialist_1024.png');
      if (vp.name === '1280x800') await maybeSaveShot('after_specialist_1280.png');
    }
  }, 45000);

  test('Admin Console has zero horizontal overflow across mobile, tablet, 1024px, 1280px & desktop', async () => {
    await setSession(adminCookie);
    await navigate('/admin');

    for (const vp of CORE_AUDIT_VIEWPORTS) {
      const m = await measureLayoutAtViewport(browser.cdp, vp.w, vp.h);
      expect(
        { viewport: vp.name, overflowPx: m.overflowPx, offenders: m.offenders },
        `Admin Console overflow at ${vp.name}`
      ).toEqual({ viewport: vp.name, overflowPx: 0, offenders: [] });
      if (vp.name === '320x740') await maybeSaveShot('after_admin_320.png');
    }
  }, 30000);

  test('Mobile navigation drawer, reminders popover, dialogs, and touch target heights work properly at 320px', async () => {
    await setSession(specCookie);
    await navigate('/specialist-desk');
    await measureLayoutAtViewport(browser.cdp, 320, 740);

    // Verify mobile menu button meets >= 44px touch target and opens drawer within 320px bounds
    const menuCheck = await browser.cdp.send<{
      result: {
        value: {
          btnHeight: number;
          btnWidth: number;
          menuOpen: boolean;
          menuRight: number;
          menuLeft: number;
          hasSignOut: boolean;
          hasRoleBadge: boolean;
        };
      };
    }>('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const btn = document.querySelector('.menu-button');
        const br = btn.getBoundingClientRect();
        btn.click();
        const menu = document.getElementById('site-menu');
        const mr = menu.getBoundingClientRect();
        const text = (menu.innerText || '').toUpperCase();
        return {
          btnHeight: Math.round(br.height),
          btnWidth: Math.round(br.width),
          menuOpen: menu.matches(':popover-open'),
          menuRight: Math.round(mr.right),
          menuLeft: Math.round(mr.left),
          hasSignOut: text.includes('SIGN OUT'),
          hasRoleBadge: text.includes('CAREER SPECIALIST'),
        };
      })()`,
    });

    expect(menuCheck.result.value.btnHeight).toBeGreaterThanOrEqual(44);
    expect(menuCheck.result.value.menuOpen).toBe(true);
    expect(menuCheck.result.value.menuLeft).toBeGreaterThanOrEqual(0);
    expect(menuCheck.result.value.menuRight).toBeLessThanOrEqual(320);
    expect(menuCheck.result.value.hasSignOut).toBe(true);
    expect(menuCheck.result.value.hasRoleBadge).toBe(true);
    await maybeSaveShot('after_menu_open_320.png');

    // Open Reminders popover inside 320px and verify bounds
    const remCheck = await browser.cdp.send<{
      result: { value: { remOpen: boolean; remLeft: number; remRight: number } };
    }>('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const menu = document.getElementById('site-menu');
        menu?.hidePopover?.();
        const btn = document.querySelector('.header-reminders-btn');
        btn.click();
        const pop = document.getElementById('reminders-popover');
        const pr = pop.getBoundingClientRect();
        return {
          remOpen: pop.matches(':popover-open'),
          remLeft: Math.round(pr.left),
          remRight: Math.round(pr.right),
        };
      })()`,
    });
    expect(remCheck.result.value.remOpen).toBe(true);
    expect(remCheck.result.value.remLeft).toBeGreaterThanOrEqual(0);
    expect(remCheck.result.value.remRight).toBeLessThanOrEqual(320);

    // Open Sign In modal on public view at 320x740 and check dialog bounds
    await setSession('');
    await navigate('/');
    await measureLayoutAtViewport(browser.cdp, 320, 740);
    await clickByText('Sign In');
    await Bun.sleep(250);

    const dialogCheck = await browser.cdp.send<{
      result: { value: { isOpen: boolean; left: number; right: number; bottom: number } };
    }>('Runtime.evaluate', {
      returnByValue: true,
      expression: `(() => {
        const d = document.querySelector('dialog.editorial-dialog[open]');
        const r = d.getBoundingClientRect();
        return {
          isOpen: Boolean(d),
          left: Math.round(r.left),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
        };
      })()`,
    });
    expect(dialogCheck.result.value.isOpen).toBe(true);
    expect(dialogCheck.result.value.left).toBeGreaterThanOrEqual(0);
    expect(dialogCheck.result.value.right).toBeLessThanOrEqual(320);
    expect(dialogCheck.result.value.bottom).toBeLessThanOrEqual(740);
    await maybeSaveShot('after_dialog_320.png');
  }, 30000);
});
