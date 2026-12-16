import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canEditLead } from "@/lib/permissions";
import { proposalWhere, lineAmount, STATUS_LABEL, STATUS_TONE, OPEN_STATUSES, OUT_STATUSES, defaultDates } from "@/lib/services/proposals";
import { addDays, formatDate, formatDateTime, fromDbDate, toDbDate, todayDubai } from "@/lib/dates";
import { Flash, PageHead, SERVICE_LABEL, aed } from "@/components/ui";
import { SP } from "@/lib/web";
import { accept, followUp, setStatus } from "../actions";

const FREQ = { MONTHLY: "per month", QUARTERLY: "per quarter", ANNUAL: "per year", ONE_OFF: "one-off" } as const;
const EVENT_LABEL: Record<string, string> = { CREATED: "Created", EDITED: "Edited", SENT: "Sent to client", FOLLOW_UP: "Follow-up", NEGOTIATION: "Negotiation", ACCEPTED: "Accepted", DECLINED: "Declined", WITHDRAWN: "Withdrawn" };

export default async function ProposalPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireUser();
  const { id } = await params;
  const p = await prisma.proposal.findFirst({
    where: { AND: [{ id }, proposalWhere(u)] },
    include: {
      lines: { orderBy: { sortOrder: "asc" } },
      events: { orderBy: { at: "desc" } },
      owner: { select: { name: true } },
      lead: { select: { id: true, name: true, company: true, email: true, mobile: true, stage: true, convertedClientId: true } },
      client: { select: { id: true, legalName: true, clientCode: true } },
    },
  });
  if (!p) notFound();
  const today = todayDubai();
  const canEdit = canEditLead(u, p.ownerId);
  const open = OPEN_STATUSES.includes(p.status);
  const out = OUT_STATUSES.includes(p.status);
  const late = out && p.nextFollowUpDate && fromDbDate(p.nextFollowUpDate) <= today;
  const expired = open && fromDbDate(p.validUntil) < today;
  const [vat, reasons, staff, users] = await Promise.all([
    prisma.vatRate.findFirst({ where: { code: "STANDARD", effectiveFrom: { lte: toDbDate(today) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDbDate(today) } }] }, orderBy: { effectiveFrom: "desc" } }),
    prisma.lostReason.findMany({ orderBy: { label: "asc" } }),
    canEdit && open ? prisma.user.findMany({ where: { isActive: true, role: { key: { notIn: ["BUSINESS_DEVELOPMENT", "READ_ONLY"] } } }, select: { id: true, name: true, role: { select: { key: true } } }, orderBy: { name: "asc" } }) : Promise.resolve([]),
    prisma.user.findMany({ where: { id: { in: [...new Set(p.events.map((e) => e.userId).filter(Boolean) as string[])] } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(users.map((x) => [x.id, x.name]));
  const vatRate = vat ? Number(vat.rate) : null;
  const firstYear = Number(p.firstYearValue);
  const needsNewClient = !p.clientId && p.lead && !p.lead.convertedClientId;
  const nextDate = p.nextFollowUpDate ? fromDbDate(p.nextFollowUpDate) : defaultDates(today).nextFollowUpDate;
  const recipient = p.client ? (
    <Link href={`/clients/${p.client.id}`} className="text-brand-accent hover:underline">{p.client.legalName}</Link>
  ) : p.lead ? (
    <><Link href={`/leads/${p.lead.id}`} className="text-brand-accent hover:underline">{p.lead.company ?? p.lead.name}</Link> (lead)</>
  ) : null;

  return (
    <>
      <PageHead title={p.title} sub={<><span className="font-mono">{p.number}</span> · for {recipient} · owner {p.owner.name}</>}>
        <span className={`chip ${STATUS_TONE[p.status]}`}>{STATUS_LABEL[p.status]}</span>
        {expired && <span className="chip t-red">Past its valid-until date</span>}
        <a className="btn" href={`/proposal-print/${p.id}`} target="_blank" rel="noopener">Printable proposal</a>
        {canEdit && open && <Link className="btn" href={`/proposals/${p.id}/edit`}>Edit</Link>}
      </PageHead>
      <Flash sp={await searchParams} />
      {late && <div className="err mb-3">Follow-up was due {formatDate(p.nextFollowUpDate)}{p.nextFollowUpNote ? `: ${p.nextFollowUpNote}` : ""}. Log what happened and set the next date.</div>}

      <section className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="card p-3"><div className="lbl">First-year value (excl. VAT)</div><div className="text-xl font-semibold tabular-nums">{aed(firstYear)}</div></div>
        <div className="card p-3"><div className="lbl">Recurring, per year</div><div className="text-xl font-semibold tabular-nums">{aed(p.recurringAnnualValue)}</div></div>
        <div className="card p-3"><div className="lbl">One-off fees</div><div className="text-xl font-semibold tabular-nums">{aed(p.oneOffValue)}</div></div>
        <div className="card p-3"><div className="lbl">{out ? "Next follow-up" : "Dates"}</div><div className="text-[13px]">{out ? <strong className={late ? "text-[var(--red)]" : ""}>{formatDate(p.nextFollowUpDate)}</strong> : null}<div className="text-muted">Issued {formatDate(p.issueDate)} · valid until {formatDate(p.validUntil)}</div></div></div>
      </section>

      {canEdit && open && (
        <section className="mb-4 grid gap-4 lg:grid-cols-3">
          {p.status === "DRAFT" ? (
            <form action={setStatus} className="card space-y-2 p-4">
              <h2 className="h2">Send to the client</h2>
              <p className="text-[12.5px] text-muted">Send the printable proposal by email yourself, then record it here. The follow-up date drives your reminders.</p>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="to" value="SENT" />
              <label className="block"><span className="lbl">Follow up on *</span><input className="inp w-full" type="date" name="nextFollowUpDate" required defaultValue={nextDate} /></label>
              <input className="inp w-full" name="note" placeholder="Note, e.g. sent to the director by email" aria-label="Note" />
              <button className="btn btn-primary">Mark as sent</button>
            </form>
          ) : (
            <form action={followUp} className="card space-y-2 p-4">
              <h2 className="h2">Log a follow-up</h2>
              <input type="hidden" name="id" value={p.id} />
              <textarea className="inp w-full" name="note" rows={3} required placeholder="What happened? e.g. Called Khalid; wants the bookkeeping fee monthly" aria-label="What happened" />
              <label className="block"><span className="lbl">Next follow-up *</span><input className="inp w-full" type="date" name="nextFollowUpDate" required defaultValue={addDays(today, 3)} /></label>
              <input className="inp w-full" name="nextFollowUpNote" placeholder="Plan for next time" aria-label="Plan for next time" />
              <button className="btn btn-primary">Log follow-up</button>
            </form>
          )}

          <form action={accept} className="card space-y-2 p-4">
            <h2 className="h2">Client accepted</h2>
            <p className="text-[12.5px] text-muted">{needsNewClient ? "Creates the client from the lead and sets up each service below." : "Sets up each service below on the client."} Deadlines generate automatically.</p>
            <input type="hidden" name="id" value={p.id} />
            {needsNewClient && (
              <>
                <input className="inp w-full" name="clientCode" required placeholder="New client code *" aria-label="New client code" />
                <input className="inp w-full" name="legalName" required defaultValue={p.lead?.company ?? p.lead?.name ?? ""} aria-label="Legal name" />
              </>
            )}
            <label className="block"><span className="lbl">Services start on *</span><input className="inp w-full" type="date" name="contractStart" required defaultValue={today} /></label>
            <select className="sel w-full" name="partnerId" aria-label="Partner"><option value="">Partner…</option>{staff.filter((s) => ["PARTNER", "MANAGING_PARTNER"].includes(s.role.key)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select className="sel w-full" name="managerId" aria-label="Manager"><option value="">Manager…</option>{staff.filter((s) => ["MANAGER", "PARTNER", "MANAGING_PARTNER"].includes(s.role.key)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <select className="sel w-full" name="preparerId" aria-label="Preparer"><option value="">Preparer…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            <button className="btn btn-primary" disabled={p.lines.length === 0}>Accept and set up services</button>
          </form>

          <div className="space-y-4">
            {p.status === "SENT" && (
              <form action={setStatus} className="card space-y-2 p-4">
                <h2 className="h2">Client is negotiating</h2>
                <input type="hidden" name="id" value={p.id} />
                <input type="hidden" name="to" value="NEGOTIATION" />
                <input className="inp w-full" name="note" placeholder="What are they asking for?" aria-label="Negotiation note" />
                <button className="btn">Move to negotiation</button>
              </form>
            )}
            <form action={setStatus} className="card space-y-2 p-4">
              <h2 className="h2">Close without a sale</h2>
              <input type="hidden" name="id" value={p.id} />
              <select className="sel w-full" name="to" defaultValue={p.status === "DRAFT" ? "WITHDRAWN" : "DECLINED"} aria-label="Outcome">
                {p.status !== "DRAFT" && <option value="DECLINED">Client declined</option>}
                <option value="WITHDRAWN">We withdrew it</option>
              </select>
              <select className="sel w-full" name="reason" required defaultValue="" aria-label="Reason"><option value="" disabled>Reason *</option>{reasons.map((r) => <option key={r.id} value={r.label}>{r.label}</option>)}</select>
              <input className="inp w-full" name="note" placeholder="Details" aria-label="Details" />
              <button className="btn btn-danger">Close proposal</button>
            </form>
          </div>
        </section>
      )}

      <section className="card mb-4 overflow-hidden">
        <h2 className="h2 border-b border-line px-3 py-2">Services and fees</h2>
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Service</th><th>Description</th><th>Billing</th><th className="text-right">Fee</th><th className="text-right">Qty</th><th className="text-right">Discount</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              {p.lines.map((l) => {
                const amt = lineAmount({ fee: Number(l.fee), quantity: Number(l.quantity), discountPct: Number(l.discountPct), billingFrequency: l.billingFrequency });
                return (
                  <tr key={l.id}>
                    <td>{SERVICE_LABEL[l.serviceLine]}</td><td>{l.description}</td><td>{FREQ[l.billingFrequency]}</td>
                    <td className="text-right tabular-nums">{aed(l.fee)}</td><td className="text-right tabular-nums">{Number(l.quantity)}</td>
                    <td className="text-right tabular-nums">{Number(l.discountPct) ? `${Number(l.discountPct)}%` : "—"}</td>
                    <td className="text-right tabular-nums">{aed(amt)} <span className="text-muted">{FREQ[l.billingFrequency]}</span></td>
                  </tr>
                );
              })}
              {p.lines.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-muted">No services yet. {canEdit && open && <Link className="text-brand-accent" href={`/proposals/${p.id}/edit`}>Add them</Link>}</td></tr>}
            </tbody>
            {p.lines.length > 0 && (
              <tfoot>
                <tr><td colSpan={6} className="text-right text-muted">First-year value excl. VAT</td><td className="text-right font-semibold tabular-nums">{aed(firstYear)}</td></tr>
                {vatRate !== null && <tr><td colSpan={6} className="text-right text-muted">VAT at {vatRate}% (current standard rate)</td><td className="text-right tabular-nums">{aed(Math.round(firstYear * vatRate) / 100)}</td></tr>}
                {vatRate !== null && <tr><td colSpan={6} className="text-right text-muted">First-year value incl. VAT</td><td className="text-right font-semibold tabular-nums">{aed(firstYear + Math.round(firstYear * vatRate) / 100)}</td></tr>}
              </tfoot>
            )}
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-3">
        <section className="card overflow-hidden lg:col-span-2">
          <h2 className="h2 border-b border-line px-3 py-2">History</h2>
          <ol className="divide-y divide-[var(--line)]">
            {p.events.map((e) => (
              <li key={e.id} className="flex gap-3 px-4 py-2">
                <span className="w-36 shrink-0 text-[11.5px] text-muted">{formatDateTime(e.at)}</span>
                <span className={`chip h-fit ${e.kind === "ACCEPTED" ? "t-green" : e.kind === "DECLINED" ? "t-red" : e.kind === "FOLLOW_UP" ? "t-blue" : "t-grey"}`}>{EVENT_LABEL[e.kind] ?? e.kind}</span>
                <div className="min-w-0">
                  <div>{e.note ?? ""}</div>
                  <div className="text-[11.5px] text-muted">{e.userId ? names.get(e.userId) : "System"}{e.nextFollowUpDate ? ` · next follow-up ${formatDate(e.nextFollowUpDate)}` : ""}</div>
                </div>
              </li>
            ))}
          </ol>
        </section>
        <section className="card space-y-3 p-4">
          <h2 className="h2">Details</h2>
          {p.lead && <p className="text-[13px]">Contact: {p.lead.name}{p.lead.email ? ` · ${p.lead.email}` : ""}{p.lead.mobile ? ` · ${p.lead.mobile}` : ""}</p>}
          {p.closeReason && <p className="text-[13px]"><span className="text-muted">Reason closed:</span> {p.closeReason}</p>}
          {p.terms && <div><div className="lbl">Terms</div><p className="whitespace-pre-line text-[13px]">{p.terms}</p></div>}
          {p.notes && <div><div className="lbl">Internal notes</div><p className="whitespace-pre-line text-[13px]">{p.notes}</p></div>}
        </section>
      </div>
    </>
  );
}
