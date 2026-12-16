/**
 * Proposal lifecycle checks against the real database (uses the console mail transport).
 *   MAIL_TRANSPORT=console npx tsx scripts/proposals-check.ts
 */
import { prisma } from "../src/lib/db";
import { Actor } from "../src/lib/permissions";
import { createLead } from "../src/lib/services/leads";
import { acceptProposal, changeProposalStatus, createProposal, listProposals, logFollowUp, proposalFigures } from "../src/lib/services/proposals";
import { runProposalReminders } from "../src/lib/engine/reminders";
import { outbox } from "../src/lib/mailer";
import { setSetting } from "../src/lib/settings";
import { addDays, todayDubai } from "../src/lib/dates";
import { loadCalendar } from "../src/lib/engine/calendar";

const results: boolean[] = [];
const check = (n: string, ok: boolean, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? " — " + d : ""}`); };
async function rejects(f: () => Promise<unknown>) { try { await f(); return false; } catch { return true; } }
async function actor(email: string): Promise<Actor> {
  const u = await prisma.user.findUniqueOrThrow({ where: { email }, include: { role: true, reports: true } });
  return { id: u.id, role: u.role.key, teamIds: u.reports.map((r) => r.id) };
}

async function main() {
  process.env.MAIL_TRANSPORT = "console";
  await setSetting("email.paused", "false");
  const bd = await actor("bd@tabconsultants.test");
  const mp = await actor("mp@tabconsultants.test");
  const acc = await actor("accountant@tabconsultants.test");
  const today = todayDubai();
  const stamp = Date.now().toString().slice(-6);

  const lead = await createLead(bd, { name: "Test Prospect", company: `Proposal Test ${stamp} LLC`, source: "REFERRAL", ownerId: bd.id, nextActionDate: addDays(today, 1), serviceInterest: ["VAT"] });
  const lines = [
    { serviceLine: "VAT", description: "Quarterly VAT returns", billingFrequency: "QUARTERLY", fee: 3000 },
    { serviceLine: "BOOKKEEPING", description: "Monthly bookkeeping", billingFrequency: "MONTHLY", fee: 2000, discountPct: 10 },
    { serviceLine: "BUSINESS_SETUP", description: "VAT registration", billingFrequency: "ONE_OFF", fee: 3500 },
  ];
  const base = { title: "VAT and bookkeeping", leadId: lead.id, ownerId: bd.id, issueDate: today, validUntil: addDays(today, 30), nextFollowUpDate: "", lines };

  const p = await createProposal(bd, base);
  check("proposal created as a draft with a gapless number", p.status === "DRAFT" && /^PRO-\d{4}-\d{4}$/.test(p.number), p.number);
  check("value: 12,000 + 21,600 recurring + 3,500 one-off = 37,100", Number(p.firstYearValue) === 37100 && Number(p.recurringAnnualValue) === 33600, String(p.firstYearValue));
  const p2 = await createProposal(bd, base);
  const n1 = Number(p.number.slice(-4)), n2 = Number(p2.number.slice(-4));
  check("next proposal number follows on", n2 === n1 + 1, `${p.number} → ${p2.number}`);

  check("sending without a follow-up date is refused", await rejects(() => changeProposalStatus(bd, p.id, { to: "SENT" })));
  await changeProposalStatus(bd, p.id, { to: "SENT", nextFollowUpDate: today });
  const l1 = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  check("sending moves the lead to Proposal Sent", l1.stage === "PROPOSAL_SENT", l1.stage);
  let dbRefused = false;
  try { await prisma.$executeRawUnsafe(`UPDATE proposal SET "nextFollowUpDate" = NULL WHERE id = '${p.id}'`); } catch { dbRefused = true; }
  check("database refuses a sent proposal with no follow-up date", dbRefused);

  check("an accountant (own leads only) cannot touch BD's proposal", await rejects(() => logFollowUp(acc, p.id, { note: "x", nextFollowUpDate: today })));

  const cal = await loadCalendar();
  outbox.length = 0;
  const r1 = await runProposalReminders();
  const r2 = await runProposalReminders();
  const mine = outbox.filter((m) => m.subject.includes(p.number));
  if (cal.isWorkingDay(today)) check("follow-up due today emails the owner once, never twice", mine.length === 1 && r2.sent === 0, `run 1 sent ${r1.sent}, run 2 sent ${r2.sent}`);
  else check("non-working day: no follow-up emails", r1.sent === 0);

  const figBefore = await proposalFigures(bd);
  const dueList = await listProposals(bd, { status: "ALL", followUp: "due" });
  check("'follow-up due' figure equals the list it opens", figBefore.due.n === dueList.total, `${figBefore.due.n} vs ${dueList.total}`);
  const openList = await listProposals(bd, { status: "OPEN" });
  check("'open proposals' figure and value equal the list", figBefore.open.n === openList.total && Math.abs(figBefore.open.value - openList.value) < 0.01, `${figBefore.open.n} / ${openList.total}`);

  await logFollowUp(bd, p.id, { note: "Called the director, happy with the scope", nextFollowUpDate: addDays(today, 2) });
  const after = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id }, include: { events: true } });
  const leadComms = await prisma.communication.count({ where: { leadId: lead.id } });
  check("follow-up moves the next date, is recorded in history and on the lead", after.events.some((e) => e.kind === "FOLLOW_UP") && leadComms === 1 && after.nextFollowUpDate?.toISOString().slice(0, 10) === addDays(today, 2));

  await changeProposalStatus(bd, p.id, { to: "NEGOTIATION" });
  check("declining needs a reason", await rejects(() => changeProposalStatus(bd, p2.id, { to: "WITHDRAWN" })));
  await changeProposalStatus(bd, p2.id, { to: "WITHDRAWN", reason: "Duplicate" });

  const code = `PT-${stamp}`;
  const clientId = await acceptProposal(bd, p.id, { clientCode: code, legalName: `Proposal Test ${stamp} LLC`, contractStart: today });
  const c = await prisma.client.findUniqueOrThrow({ where: { id: clientId }, include: { engagements: true } });
  const won = await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } });
  const wonLead = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
  check("accepting converts the lead to a client", c.clientCode === code && wonLead.stage === "WON" && wonLead.convertedClientId === clientId);
  check("each proposal line becomes a service at its net fee", c.engagements.length === 3 && c.engagements.some((e) => e.serviceLine === "BOOKKEEPING" && Number(e.fee) === 1800 && e.billingFrequency === "MONTHLY"), c.engagements.map((e) => `${e.serviceLine} ${e.fee}`).join(", "));
  check("accepted proposal is closed and linked to the client", won.status === "ACCEPTED" && won.clientId === clientId && won.nextFollowUpDate === null);
  check("an accepted proposal cannot be accepted again", await rejects(() => acceptProposal(bd, p.id, { contractStart: today })));

  const c4 = await prisma.client.findUniqueOrThrow({ where: { clientCode: "TAB-1002" } });
  check("Business Development cannot propose to an existing client (no client access)", await rejects(() => createProposal(bd, { ...base, leadId: "", clientId: c4.id })));
  const upsell = await createProposal(mp, { ...base, title: "Transfer pricing add-on", leadId: "", clientId: c4.id, ownerId: mp.id, lines: [{ serviceLine: "TRANSFER_PRICING", description: "TP Local File", billingFrequency: "ANNUAL", fee: 18000 }] });
  await changeProposalStatus(mp, upsell.id, { to: "SENT", nextFollowUpDate: addDays(today, 5) });
  const before4 = await prisma.serviceEngagement.count({ where: { clientId: c4.id } });
  await acceptProposal(mp, upsell.id, { contractStart: today });
  check("accepting an upsell adds the service to the existing client", (await prisma.serviceEngagement.count({ where: { clientId: c4.id } })) === before4 + 1);

  let auditOk = false;
  try { await prisma.$executeRawUnsafe(`DELETE FROM proposal_event WHERE "proposalId" = '${p.id}'`); } catch { auditOk = true; }
  check("proposal history cannot be deleted", auditOk);

  await setSetting("email.paused", "true");
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} proposal checks passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
