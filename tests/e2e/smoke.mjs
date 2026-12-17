// End-to-end smoke test across roles. Usage: node tests/e2e/smoke.mjs [shotsDir]
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { authenticator } from "otplib";
import { PrismaClient } from "@prisma/client";
const db = new PrismaClient();

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const SHOTS = process.argv[2];
const PW = process.env.DEMO_PASSWORD ?? "TabDemo!2026";
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`); };

async function login(browser, email) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="email"]', email);
  await page.fill('input[name="password"]', PW);
  await page.click("button:has-text('Continue')");
  await page.waitForURL(/\/login\/2fa/);
  const secretEl = page.locator(".font-mono.break-all");
  const secret = (await secretEl.count()) ? (await secretEl.textContent()).trim() : (await db.user.findUnique({ where: { email } })).totpSecret;
  await page.fill('input[name="code"]', authenticator.generate(secret));
  await page.click("button:has-text('Verify')");
  await page.waitForURL(`${BASE}/`);
  return { ctx, page };
}

const shot = async (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });

const browser = await chromium.launch();
try {
  // Wrong password is rejected without revealing the account
  {
    const p = await (await browser.newContext()).newPage();
    await p.goto(`${BASE}/login`);
    await p.fill('input[name="email"]', "mp@tabconsultants.test");
    await p.fill('input[name="password"]', "wrong-password");
    await p.click("button:has-text('Continue')");
    await p.waitForURL(/error=/);
    const body = await p.locator(".err").innerText();
    check("wrong password rejected", body.includes("Email or password is incorrect") || body.includes("temporarily locked"), body.slice(0, 120));
  }

  // Managing Partner
  const { page: mp } = await login(browser, "mp@tabconsultants.test");
  check("MP reaches dashboard with 2FA", (await mp.textContent("h1")) === "Dashboard");
  await shot(mp, "01-dashboard");
  const overdueCard = await mp.locator("a:has-text('Overdue')").first().textContent();
  const overdueN = Number(overdueCard.replace(/\D/g, ""));
  await mp.locator("a:has-text('Overdue')").first().click();
  await mp.waitForURL(/status=OVERDUE/);
  const listTotal = Number(((await mp.locator("text=/of \\d+/").first().textContent()).match(/of ([\d,]+)/) ?? [0, "0"])[1].replace(",", ""));
  check("dashboard 'Overdue' figure matches the list it opens", overdueN === listTotal, `${overdueN} vs ${listTotal}`);
  await mp.goto(`${BASE}/`);
  check("dashboard shows a Tax & compliance section and menu item", (await mp.locator("h2:has-text('Tax & compliance')").count()) >= 1 && (await mp.locator("nav a:has-text('Tax & compliance')").count()) >= 1);
  const vatN = Number((await mp.locator("a:has-text('VAT returns due in 30 days') > div").nth(1).textContent()).trim());
  await mp.locator("a:has-text('VAT returns due in 30 days')").click();
  await mp.waitForURL(/type=VAT_RETURN/);
  const vatList = Number(((await mp.locator("text=/of \\d+/").first().textContent()).match(/of ([\d,]+)/) ?? [0, "-1"])[1].replace(",", ""));
  check("dashboard 'VAT returns due in 30 days' matches its list", vatN === vatList, `${vatN} vs ${vatList}`);
  await mp.goto(`${BASE}/obligations?view=firm&status=OPEN`);
  await shot(mp, "02-obligations-list");
  for (const m of ["kanban", "calendar", "year"]) {
    await mp.goto(`${BASE}/obligations?view=firm&mode=${m}`);
    check(`obligations ${m} view renders`, !(await mp.textContent("body")).includes("could not be shown"));
    await shot(mp, `03-obligations-${m}`);
  }
  // Inline status change from the list
  await mp.goto(`${BASE}/obligations?view=firm&status=UPCOMING`);
  const firstSelect = mp.locator('select[form^="st-"]').first();
  await firstSelect.selectOption("IN_PREPARATION");
  await mp.waitForURL(/ok=/);
  check("inline status change saves", (await mp.textContent("body")).includes("Status updated"));
  // Clients
  await mp.goto(`${BASE}/clients`);
  const mpClients = Number(((await mp.locator("text=/client\\(s\\) in view/").textContent()).match(/\d+/) ?? [0])[0]);
  check("MP sees every client (20 demo + any created by tests)", mpClients >= 20, String(mpClients));
  await shot(mp, "04-clients");
  const ex = await mp.request.get(`${BASE}/api/clients/export`);
  check("Excel export of the client view downloads", ex.status() === 200 && (ex.headers()["content-type"] ?? "").includes("spreadsheetml"), String(ex.status()));
  const au = await mp.request.get(`${BASE}/api/audit/export`);
  check("audit trail exports to CSV", au.status() === 200 && (await au.text()).startsWith("at,userId"), String(au.status()));
  await mp.fill('input[name="q"]', "100400000007919");
  await mp.click("button:has-text('Apply')");
  check("search by VAT TRN finds the client", (await mp.locator("tbody tr").count()) === 1);
  await mp.goto(`${BASE}/clients`);
  await mp.locator("tbody a").first().click();
  await mp.waitForURL(/\/clients\/[a-z0-9]+$/);
  for (const t of ["contacts", "services", "obligations", "communication", "tasks", "notes", "audit", "documents"]) {
    await mp.goto(mp.url().split("?")[0] + `?tab=${t}`);
    check(`client tab ${t}`, !(await mp.textContent("body")).includes("could not be shown"));
    if (t === "obligations") await shot(mp, "05-client-obligations");
  }
  await mp.goto(`${BASE}/leads`);
  await shot(mp, "06-leads");
  // Proposals
  await mp.goto(`${BASE}/`);
  const openN = Number((await mp.locator("a:has-text('Open proposals') > div").nth(1).textContent()).trim());
  await mp.goto(`${BASE}/proposals?status=OPEN`);
  const openListN = Number(((await mp.locator("text=/\\d+ proposal\\(s\\)/").first().textContent()).match(/\d+/) ?? ["-2"])[0]);
  check("dashboard 'Open proposals' figure matches the proposals list", openN === openListN, `${openN} vs ${openListN}`);
  await shot(mp, "10-proposals");
  await mp.goto(`${BASE}/proposals/new`);
  await mp.fill('input[name="title"]', "E2E test proposal");
  const forOpt = await mp.locator('select[name="for"] optgroup[label^="Leads"] option').first().getAttribute("value");
  await mp.selectOption('select[name="for"]', forOpt);
  await mp.fill('input[name="l0_description"]', "Quarterly VAT returns");
  await mp.fill('input[name="l0_fee"]', "3000");
  await mp.selectOption('select[name="l0_billingFrequency"]', "QUARTERLY");
  await mp.click("button:has-text('Save draft')");
  await mp.waitForURL(/\/proposals\/[a-z0-9]+\?ok=/);
  const body = await mp.textContent("main");
  check("a proposal can be created from the form, valued at 4 x 3,000", body.includes("Proposal saved as a draft") && body.includes("12,000"));
  await shot(mp, "11-proposal-detail");
  await mp.fill('input[name="nextFollowUpDate"]', new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10));
  await mp.click("button:has-text('Mark as sent')");
  const sentOk = await mp.waitForSelector("text=Marked as sent", { timeout: 10000 }).then(() => true).catch(() => false);
  check("marking as sent works", sentOk && (await mp.locator("button:has-text('Log follow-up')").count()) === 1);
  const printHref = await mp.locator("a:has-text('Printable proposal')").getAttribute("href");
  await mp.goto(`${BASE}${printHref}`);
  check("printable proposal shows the firm letterhead and totals", (await mp.textContent("body")).includes("Prepared for") && (await mp.textContent("body")).includes("First-year total"));
  await shot(mp, "12-proposal-print");
  await mp.goto(`${BASE}/work`);
  await shot(mp, "07-my-work");
  await mp.goto(`${BASE}/settings?tab=rules`);
  await shot(mp, "08-settings-rules");
  await mp.goto(`${BASE}/settings?tab=connectors`);
  await shot(mp, "09-settings-connectors");
  await mp.goto(`${BASE}/reports/missing-data`);
  check("missing-data report lists the 2 clients without a year-end", (await mp.locator("tbody tr").count()) === 2);

  // Business Development: leads only
  const { page: bd } = await login(browser, "bd@tabconsultants.test");
  const denied = (pg) => pg.waitForSelector("text=could not be shown", { timeout: 8000 }).then(() => true).catch(() => false);
  await bd.goto(`${BASE}/clients`);
  check("BD cannot open clients", await denied(bd));
  await bd.goto(`${BASE}/obligations`);
  check("BD cannot open obligations", await denied(bd));
  const r = await bd.request.get(`${BASE}/api/clients/export`);
  check("BD cannot export clients (server-side 403)", r.status() === 403, String(r.status()));
  await bd.goto(`${BASE}/leads`);
  check("BD can open leads", (await bd.textContent("h1")) === "Leads");
  await bd.goto(`${BASE}/proposals/new`);
  check("BD can create proposals for leads but sees no existing clients", (await bd.locator('optgroup[label^="Leads"]').count()) === 1 && (await bd.locator('optgroup[label^="Existing clients"]').count()) === 0);

  // Accountant: assigned clients only
  const { page: ac } = await login(browser, "accountant@tabconsultants.test");
  await ac.goto(`${BASE}/clients`);
  const acClients = Number(((await ac.locator("text=/client\\(s\\) in view/").textContent()).match(/\d+/) ?? [0])[0]);
  check("Accountant sees only assigned clients", acClients > 0 && acClients < 20, String(acClients));
  await ac.goto(`${BASE}/settings`);
  check("Accountant cannot open settings", await denied(ac));

  // Read-only: no edit controls
  const { page: ro } = await login(browser, "readonly@tabconsultants.test");
  await ro.goto(`${BASE}/clients`);
  check("Read-only sees no 'New client' button", (await ro.locator("a:has-text('New client')").count()) === 0);
  await ro.goto(`${BASE}/proposals`);
  check("Read-only can view proposals but not create them", (await ro.textContent("h1")) === "Proposals" && (await ro.locator("a:has-text('New proposal')").count()) === 0);
  await ro.goto(`${BASE}/obligations?view=firm`);
  check("Read-only has no inline status control", (await ro.locator('select[form^="st-"]').count()) === 0);

  // Phone width: no horizontal page scroll on dashboard
  const mob = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await mob.context().addCookies(await mp.context().cookies());
  await mob.goto(`${BASE}/`);
  const sw = await mob.evaluate(() => document.documentElement.scrollWidth);
  check("dashboard has no horizontal scroll at phone width", sw <= 390, String(sw));
} finally {
  await browser.close();
  await db.$disconnect();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
