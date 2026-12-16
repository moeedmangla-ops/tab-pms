/**
 * Proposals: priced offers to a lead or an existing client, with mandatory
 * follow-up dates while they are out, an append-only history, and acceptance
 * that turns the proposal's lines into service engagements (and obligations).
 */
import { BillingFrequency, Prisma, ProposalStatus, ServiceLine } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { prisma } from "../db";
import { audit } from "../audit";
import { Actor, ForbiddenError, access, canEditLead, clientWhere, leadWhere, requirePermission } from "../permissions";
import { addDays, addMonths, toDbDate, todayDubai, YMD } from "../dates";
import { ValidationError } from "./obligations";
import { convertLead } from "./leads";
import { generateObligations } from "../engine/generate";

export const PROPOSAL_MAX_LINES = 8;
export const OPEN_STATUSES: ProposalStatus[] = ["DRAFT", "SENT", "NEGOTIATION"];
export const OUT_STATUSES: ProposalStatus[] = ["SENT", "NEGOTIATION"]; // with the prospect
export const CLOSED_STATUSES: ProposalStatus[] = ["ACCEPTED", "DECLINED", "WITHDRAWN"];

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  DRAFT: "Draft",
  SENT: "Sent",
  NEGOTIATION: "Negotiation",
  ACCEPTED: "Accepted",
  DECLINED: "Declined",
  WITHDRAWN: "Withdrawn",
};

export const STATUS_TONE: Record<ProposalStatus, string> = { DRAFT: "t-grey", SENT: "t-blue", NEGOTIATION: "t-amber", ACCEPTED: "t-green", DECLINED: "t-red", WITHDRAWN: "t-grey" };

// ───────────── Pure calculations (unit-tested) ─────────────

const PERIODS_PER_YEAR: Record<BillingFrequency, number> = { ONE_OFF: 0, MONTHLY: 12, QUARTERLY: 4, ANNUAL: 1 };

export type LineCalc = { billingFrequency: BillingFrequency; fee: number; quantity: number; discountPct: number };

/** Amount per billing period (or the one-off amount), after quantity and discount, excluding VAT. */
export function lineAmount(l: LineCalc): number {
  return round2(l.fee * l.quantity * (1 - l.discountPct / 100));
}

export function computeTotals(lines: LineCalc[]) {
  let recurringAnnualValue = 0;
  let oneOffValue = 0;
  for (const l of lines) {
    const a = lineAmount(l);
    if (l.billingFrequency === "ONE_OFF") oneOffValue += a;
    else recurringAnnualValue += a * PERIODS_PER_YEAR[l.billingFrequency];
  }
  recurringAnnualValue = round2(recurringAnnualValue);
  oneOffValue = round2(oneOffValue);
  return { recurringAnnualValue, oneOffValue, firstYearValue: round2(recurringAnnualValue + oneOffValue) };
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** Which status changes are allowed. Returns an error message or null. */
export function validateProposalTransition(from: ProposalStatus, to: ProposalStatus, opts: { nextFollowUpDate?: string | null; reason?: string | null; lineCount: number }): string | null {
  if (from === to) return "The proposal is already in that status.";
  if (CLOSED_STATUSES.includes(from)) return `A ${STATUS_LABEL[from].toLowerCase()} proposal is closed. Create a new proposal instead.`;
  if (to === "DRAFT") return "A proposal cannot go back to Draft.";
  if ((to === "SENT" || to === "NEGOTIATION") && !opts.nextFollowUpDate) return "Set the next follow-up date: every proposal with the prospect needs one.";
  if (to === "SENT" && opts.lineCount === 0) return "Add at least one priced service before sending.";
  if (to === "NEGOTIATION" && from === "DRAFT") return "Mark the proposal as sent first.";
  if ((to === "DECLINED" || to === "WITHDRAWN") && !opts.reason?.trim()) return "A reason is required.";
  if (to === "ACCEPTED" && opts.lineCount === 0) return "A proposal with no services cannot be accepted.";
  return null;
}

// ───────────── Permissions ─────────────

/** Proposals follow the Leads permissions (BUILD_SPEC Section 10). */
export function proposalWhere(actor: Actor): Prisma.ProposalWhereInput {
  const a = requirePermission(actor, "leads");
  return a.scope === "all" ? { deletedAt: null } : { deletedAt: null, ownerId: actor.id };
}

async function loadEditable(actor: Actor, id: string) {
  const p = await prisma.proposal.findFirst({ where: { AND: [{ id }, proposalWhere(actor)] }, include: { lines: true } });
  if (!p) throw new ForbiddenError("Proposal not found or not accessible.");
  if (!canEditLead(actor, p.ownerId)) throw new ForbiddenError();
  return p;
}

// ───────────── Input ─────────────

const optStr = z.string().trim().optional().transform((v) => (v ? v : null));
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");

export const LineInput = z.object({
  serviceLine: z.nativeEnum(ServiceLine),
  description: z.string().trim().min(2, "Each service needs a description"),
  billingFrequency: z.nativeEnum(BillingFrequency),
  fee: z.coerce.number().nonnegative("Fee cannot be negative"),
  quantity: z.coerce.number().positive("Quantity must be more than 0").default(1),
  discountPct: z.coerce.number().min(0).max(100, "Discount is a percentage, 0–100").default(0),
});

export const ProposalInput = z
  .object({
    title: z.string().trim().min(3, "Give the proposal a title"),
    leadId: optStr,
    clientId: optStr,
    ownerId: z.string().min(1, "Owner is required"),
    issueDate: ymd,
    validUntil: ymd,
    nextFollowUpDate: ymd.optional().or(z.literal("")).transform((v) => v || null),
    nextFollowUpNote: optStr,
    terms: optStr,
    notes: optStr,
    lines: z.array(LineInput).max(30),
  })
  .refine((d) => d.leadId || d.clientId, { message: "Choose the lead or client this proposal is for", path: ["leadId"] })
  .refine((d) => d.validUntil >= d.issueDate, { message: "Valid-until must be on or after the issue date", path: ["validUntil"] });

export type ProposalInputT = z.infer<typeof ProposalInput>;

export const DEFAULT_TERMS =
  "Fees exclude VAT, which is charged at the prevailing rate. Recurring fees are invoiced in advance for each billing period; one-off fees are invoiced on engagement. This proposal is valid until the date shown. Work begins on receipt of the signed engagement letter.";

async function checkRecipient(actor: Actor, d: { leadId: string | null; clientId: string | null }) {
  if (d.leadId) {
    const l = await prisma.lead.findFirst({ where: { AND: [{ id: d.leadId, deletedAt: null }, leadWhere(actor)] } });
    if (!l) throw new ForbiddenError("That lead is not accessible to you.");
  }
  if (d.clientId) {
    if (access(actor, "clients").scope === "none") throw new ForbiddenError("Your role cannot create proposals for existing clients.");
    const c = await prisma.client.findFirst({ where: { AND: [{ id: d.clientId, deletedAt: null }, clientWhere(actor)] } });
    if (!c) throw new ForbiddenError("That client is not accessible to you.");
  }
}

/** Gapless per-year number, allocated atomically in the caller's transaction. */
async function nextNumber(tx: Prisma.TransactionClient, year: number): Promise<string> {
  const rows = await tx.$queryRaw<{ n: number }[]>`
    INSERT INTO invoice_series (id, prefix, year, "nextNumber") VALUES (${`ser_${randomUUID()}`}, 'PRO', ${year}, 2)
    ON CONFLICT (prefix, year) DO UPDATE SET "nextNumber" = invoice_series."nextNumber" + 1
    RETURNING ("nextNumber" - 1) AS n`;
  return `PRO-${year}-${String(rows[0].n).padStart(4, "0")}`;
}

function lineRows(lines: ProposalInputT["lines"]) {
  return lines.map((l, i) => ({ ...l, sortOrder: i + 1 }));
}

export async function createProposal(actor: Actor, raw: unknown, ip?: string | null) {
  requirePermission(actor, "leads", "edit");
  const d = ProposalInput.parse(raw);
  if (!canEditLead(actor, d.ownerId) && d.ownerId !== actor.id) throw new ForbiddenError("You can only create proposals you own.");
  await checkRecipient(actor, d);
  const totals = computeTotals(d.lines);
  return prisma.$transaction(async (tx) => {
    const number = await nextNumber(tx, Number(d.issueDate.slice(0, 4)));
    const p = await tx.proposal.create({
      data: {
        number,
        title: d.title,
        leadId: d.leadId,
        clientId: d.clientId,
        ownerId: d.ownerId,
        issueDate: toDbDate(d.issueDate),
        validUntil: toDbDate(d.validUntil),
        nextFollowUpDate: d.nextFollowUpDate ? toDbDate(d.nextFollowUpDate) : null,
        nextFollowUpNote: d.nextFollowUpNote,
        terms: d.terms,
        notes: d.notes,
        ...totals,
        lines: { create: lineRows(d.lines) },
        events: { create: { kind: "CREATED", userId: actor.id, note: `Draft created — ${d.lines.length} service(s), first-year value AED ${totals.firstYearValue.toLocaleString("en-AE")}` } },
      },
    });
    await audit(tx, { userId: actor.id, ip, action: "CREATE", table: "proposal", recordId: p.id, after: { number, title: d.title, firstYearValue: totals.firstYearValue } });
    return p;
  });
}

export async function updateProposal(actor: Actor, id: string, raw: unknown, ip?: string | null) {
  const before = await loadEditable(actor, id);
  if (CLOSED_STATUSES.includes(before.status)) throw new ValidationError("A closed proposal cannot be edited.");
  const d = ProposalInput.parse(raw);
  await checkRecipient(actor, d);
  if (OUT_STATUSES.includes(before.status) && !d.nextFollowUpDate) throw new ValidationError("This proposal is with the prospect: keep a next follow-up date.");
  const totals = computeTotals(d.lines);
  return prisma.$transaction(async (tx) => {
    await tx.proposalLine.deleteMany({ where: { proposalId: id } });
    const p = await tx.proposal.update({
      where: { id },
      data: {
        title: d.title,
        leadId: d.leadId,
        clientId: d.clientId,
        ownerId: d.ownerId,
        issueDate: toDbDate(d.issueDate),
        validUntil: toDbDate(d.validUntil),
        nextFollowUpDate: d.nextFollowUpDate ? toDbDate(d.nextFollowUpDate) : null,
        nextFollowUpNote: d.nextFollowUpNote,
        terms: d.terms,
        notes: d.notes,
        ...totals,
        lines: { create: lineRows(d.lines) },
      },
    });
    const changed = Number(before.firstYearValue) !== totals.firstYearValue ? ` First-year value AED ${Number(before.firstYearValue).toLocaleString("en-AE")} → AED ${totals.firstYearValue.toLocaleString("en-AE")}.` : "";
    await tx.proposalEvent.create({ data: { proposalId: id, kind: "EDITED", userId: actor.id, note: `Proposal edited.${changed}` } });
    await audit(tx, { userId: actor.id, ip, action: "UPDATE", table: "proposal", recordId: id, before, after: p });
    return p;
  });
}

/** Lead stage follows the proposal: sent → Proposal Sent, negotiation → Negotiation (never moves a lead backwards). */
async function syncLeadStage(tx: Prisma.TransactionClient, leadId: string | null, to: ProposalStatus) {
  if (!leadId) return;
  const order = ["NEW", "CONTACTED", "QUALIFIED", "PROPOSAL_SENT", "NEGOTIATION"];
  const target = to === "SENT" ? "PROPOSAL_SENT" : to === "NEGOTIATION" ? "NEGOTIATION" : null;
  if (!target) return;
  const l = await tx.lead.findUnique({ where: { id: leadId } });
  if (!l || l.stage === "WON" || l.stage === "LOST") return;
  if (order.indexOf(l.stage) < order.indexOf(target)) await tx.lead.update({ where: { id: leadId }, data: { stage: target as "PROPOSAL_SENT", firstContactAt: l.firstContactAt ?? new Date() } });
}

export async function changeProposalStatus(actor: Actor, id: string, t: { to: ProposalStatus; nextFollowUpDate?: string | null; note?: string | null; reason?: string | null }, ip?: string | null) {
  const p = await loadEditable(actor, id);
  if (t.to === "ACCEPTED") throw new ValidationError("Use Accept to record the client's acceptance.");
  const follow = t.nextFollowUpDate ?? (p.nextFollowUpDate ? p.nextFollowUpDate.toISOString().slice(0, 10) : null);
  const err = validateProposalTransition(p.status, t.to, { nextFollowUpDate: follow, reason: t.reason, lineCount: p.lines.length });
  if (err) throw new ValidationError(err);
  const closing = CLOSED_STATUSES.includes(t.to);
  return prisma.$transaction(async (tx) => {
    const u = await tx.proposal.update({
      where: { id },
      data: {
        status: t.to,
        nextFollowUpDate: closing ? null : follow ? toDbDate(follow) : null,
        sentAt: t.to === "SENT" && !p.sentAt ? new Date() : undefined,
        decidedAt: closing ? new Date() : undefined,
        closeReason: closing ? t.reason : undefined,
      },
    });
    await tx.proposalEvent.create({ data: { proposalId: id, kind: t.to, userId: actor.id, note: [t.reason, t.note].filter(Boolean).join(" — ") || null, nextFollowUpDate: closing || !follow ? null : toDbDate(follow) } });
    await syncLeadStage(tx, p.leadId, t.to);
    await audit(tx, { userId: actor.id, ip, action: "UPDATE", table: "proposal", recordId: id, before: { status: p.status }, after: { status: t.to } });
    return u;
  });
}

/** Log a follow-up (call, email, meeting) and set when to follow up next. */
export async function logFollowUp(actor: Actor, id: string, f: { note: string; nextFollowUpDate: string; nextFollowUpNote?: string | null }, ip?: string | null) {
  const p = await loadEditable(actor, id);
  if (CLOSED_STATUSES.includes(p.status)) throw new ValidationError("This proposal is closed.");
  if (!f.note.trim()) throw new ValidationError("Say what happened in this follow-up.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.nextFollowUpDate)) throw new ValidationError("Set the next follow-up date.");
  return prisma.$transaction(async (tx) => {
    const u = await tx.proposal.update({ where: { id }, data: { nextFollowUpDate: toDbDate(f.nextFollowUpDate), nextFollowUpNote: f.nextFollowUpNote ?? null } });
    await tx.proposalEvent.create({ data: { proposalId: id, kind: "FOLLOW_UP", userId: actor.id, note: f.note.trim(), nextFollowUpDate: toDbDate(f.nextFollowUpDate) } });
    if (p.leadId) {
      await tx.communication.create({ data: { leadId: p.leadId, channel: "PHONE", direction: "OUTBOUND", subject: `Proposal ${p.number} follow-up`, summary: f.note.trim(), participants: [], occurredAt: new Date(), loggedById: actor.id } });
      await tx.lead.updateMany({ where: { id: p.leadId, stage: { notIn: ["WON", "LOST"] } }, data: { nextActionDate: toDbDate(f.nextFollowUpDate), nextAction: f.nextFollowUpNote ?? `Follow up proposal ${p.number}` } });
    } else if (p.clientId) {
      await tx.communication.create({ data: { clientId: p.clientId, channel: "PHONE", direction: "OUTBOUND", subject: `Proposal ${p.number} follow-up`, summary: f.note.trim(), participants: [], occurredAt: new Date(), loggedById: actor.id } });
    }
    await audit(tx, { userId: actor.id, ip, action: "UPDATE", table: "proposal", recordId: id, before: { nextFollowUpDate: p.nextFollowUpDate }, after: { nextFollowUpDate: f.nextFollowUpDate } });
    return u;
  });
}

export const AcceptInput = z.object({
  clientCode: z.string().trim().optional(),
  legalName: z.string().trim().optional(),
  contractStart: ymd,
  partnerId: optStr,
  managerId: optStr,
  preparerId: optStr,
});

/**
 * Accept: the proposal's lines become service engagements. For a lead, the lead
 * is converted to a client first. Obligations generate for the new services.
 * Returns the client id.
 */
export async function acceptProposal(actor: Actor, id: string, raw: unknown, ip?: string | null): Promise<string> {
  const p = await loadEditable(actor, id);
  const err = validateProposalTransition(p.status, "ACCEPTED", { lineCount: p.lines.length });
  if (err) throw new ValidationError(err);
  const d = AcceptInput.parse(raw);
  const team = { partnerId: d.partnerId ?? undefined, managerId: d.managerId ?? undefined, preparerId: d.preparerId ?? undefined };
  const engagements = p.lines.map((l) => ({ serviceLine: l.serviceLine, fee: lineAmount({ fee: Number(l.fee), quantity: Number(l.quantity), discountPct: Number(l.discountPct), billingFrequency: l.billingFrequency }), billingFrequency: l.billingFrequency, ...team }));

  let clientId = p.clientId;
  let servicesCreated = false;
  if (!clientId && p.leadId) {
    const lead = await prisma.lead.findUniqueOrThrow({ where: { id: p.leadId } });
    if (lead.convertedClientId) clientId = lead.convertedClientId;
    else {
      if (!d.clientCode || !d.legalName) throw new ValidationError("Enter the new client's code and legal name.");
      const c = await convertLead(actor, p.leadId, { clientCode: d.clientCode, legalName: d.legalName, engagements }, ip);
      clientId = c.id;
      servicesCreated = true; // convertLead created them from the same lines
      await prisma.serviceEngagement.updateMany({ where: { clientId }, data: { contractStart: toDbDate(d.contractStart) } });
    }
  }
  if (!clientId) throw new ValidationError("This proposal has no client or lead.");

  await prisma.$transaction(async (tx) => {
    if (!servicesCreated) {
      await tx.serviceEngagement.createMany({ data: engagements.map((e) => ({ clientId: clientId!, serviceLine: e.serviceLine, fee: e.fee, billingFrequency: e.billingFrequency, contractStart: toDbDate(d.contractStart), partnerId: d.partnerId, managerId: d.managerId, preparerId: d.preparerId })) });
    }
    await tx.proposal.update({ where: { id }, data: { status: "ACCEPTED", clientId, decidedAt: new Date(), nextFollowUpDate: null } });
    await tx.proposalEvent.create({ data: { proposalId: id, kind: "ACCEPTED", userId: actor.id, note: `Accepted — ${engagements.length} service(s) set up from ${d.contractStart}` } });
    await audit(tx, { userId: actor.id, ip, action: "UPDATE", table: "proposal", recordId: id, before: { status: p.status }, after: { status: "ACCEPTED", clientId } });
  });
  await generateObligations({ clientIds: [clientId] });
  return clientId;
}

// ───────────── Lists and figures (each figure opens a list with the same count) ─────────────

export type ProposalFilters = { status?: string; ownerId?: string; q?: string; followUp?: "due"; decided?: "month"; leadId?: string; clientId?: string };

export function monthStart(today: YMD): YMD {
  return `${today.slice(0, 7)}-01`;
}

export function proposalFilterWhere(actor: Actor, f: ProposalFilters): Prisma.ProposalWhereInput {
  const today = todayDubai();
  const and: Prisma.ProposalWhereInput[] = [proposalWhere(actor)];
  if (f.status === "OPEN" || !f.status) and.push({ status: { in: OPEN_STATUSES } });
  else if (f.status !== "ALL") and.push({ status: f.status as ProposalStatus });
  if (f.followUp === "due") and.push({ status: { in: OUT_STATUSES }, nextFollowUpDate: { lte: toDbDate(today) } });
  if (f.decided === "month") and.push({ decidedAt: { gte: new Date(`${monthStart(today)}T00:00:00+04:00`) } });
  if (f.ownerId) and.push({ ownerId: f.ownerId });
  if (f.leadId) and.push({ leadId: f.leadId });
  if (f.clientId) and.push({ clientId: f.clientId });
  if (f.q) and.push({ OR: [{ number: { contains: f.q, mode: "insensitive" } }, { title: { contains: f.q, mode: "insensitive" } }, { lead: { company: { contains: f.q, mode: "insensitive" } } }, { lead: { name: { contains: f.q, mode: "insensitive" } } }, { client: { legalName: { contains: f.q, mode: "insensitive" } } }] });
  return { AND: and };
}

export async function listProposals(actor: Actor, f: ProposalFilters, page = 1, pageSize = 50) {
  const where = proposalFilterWhere(actor, f);
  const [total, rows, sum] = await Promise.all([
    prisma.proposal.count({ where }),
    prisma.proposal.findMany({
      where,
      include: { owner: { select: { name: true } }, lead: { select: { id: true, name: true, company: true } }, client: { select: { id: true, legalName: true } } },
      orderBy: [{ nextFollowUpDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.proposal.aggregate({ where, _sum: { firstYearValue: true } }),
  ]);
  return { total, rows, page, pageSize, value: Number(sum._sum.firstYearValue ?? 0) };
}

export async function proposalFigures(actor: Actor) {
  const today = todayDubai();
  const base = (f: ProposalFilters) => proposalFilterWhere(actor, f);
  const agg = (f: ProposalFilters) => prisma.proposal.aggregate({ where: base(f), _count: true, _sum: { firstYearValue: true } });
  const yearAgo = new Date(`${addMonths(today, -12)}T00:00:00+04:00`);
  const [open, due, won, lost, won12, closed12] = await Promise.all([
    agg({ status: "OPEN" }),
    agg({ status: "ALL", followUp: "due" }),
    agg({ status: "ACCEPTED", decided: "month" }),
    agg({ status: "DECLINED", decided: "month" }),
    prisma.proposal.count({ where: { AND: [proposalWhere(actor), { status: "ACCEPTED", decidedAt: { gte: yearAgo } }] } }),
    prisma.proposal.count({ where: { AND: [proposalWhere(actor), { status: { in: ["ACCEPTED", "DECLINED"] }, decidedAt: { gte: yearAgo } }] } }),
  ]);
  const v = (a: { _sum: { firstYearValue: Prisma.Decimal | null } }) => Number(a._sum.firstYearValue ?? 0);
  return {
    open: { n: open._count, value: v(open) },
    due: { n: due._count, value: v(due) },
    won: { n: won._count, value: v(won) },
    lost: { n: lost._count, value: v(lost) },
    winRate12: closed12 ? Math.round((won12 / closed12) * 100) : null,
    today,
  };
}

export function defaultDates(today = todayDubai()) {
  return { issueDate: today, validUntil: addDays(today, 30), nextFollowUpDate: addDays(today, 3) };
}
