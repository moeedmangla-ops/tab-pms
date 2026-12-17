import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { access, leadWhere, clientWhere } from "@/lib/permissions";
import { obligationExceptionCounts, listObligations, obligationFilterWhere } from "@/lib/services/obligations";
import { proposalFigures } from "@/lib/services/proposals";
import { clientFilterWhere } from "@/lib/services/clients";
import { prisma } from "@/lib/db";
import { addDays, formatDate, formatDateTime, toDbDate, todayDubai } from "@/lib/dates";
import { PageHead, Stat, StatusChip, TYPE_LABEL, aed } from "@/components/ui";
import { tone, isOverdue } from "@/lib/engine/workflow";

export default async function Dashboard() {
  const u = await requireUser();
  const today = todayDubai();
  const seeObl = access(u, "obligations").scope !== "none";
  const seeLeads = access(u, "leads").scope !== "none";
  const seeClients = access(u, "clients").scope !== "none";

  const c = seeObl ? await obligationExceptionCounts(u) : null;
  const leadBase = seeLeads ? { AND: [leadWhere(u), { deletedAt: null, stage: { notIn: ["WON", "LOST"] as ("WON" | "LOST")[] } }] } : null;
  // Tax figures by type: each count uses the same filter as the list it opens.
  const taxWindows = [
    { type: "VAT_RETURN" as const, label: "VAT returns due in 30 days", to: addDays(today, 30) },
    { type: "CT_RETURN" as const, label: "Corporate Tax returns due in 90 days", to: addDays(today, 90) },
    { type: "TRADE_LICENCE_RENEWAL" as const, label: "Licence renewals in 60 days", to: addDays(today, 60) },
  ];
  const taxCounts = seeObl ? await Promise.all(taxWindows.map((w) => prisma.obligation.count({ where: obligationFilterWhere(u, { view: "firm", status: "OPEN", type: w.type, dueFrom: today, dueTo: w.to }) }))) : [];
  const clientCount = seeClients ? await prisma.client.count({ where: clientFilterWhere(u, {}) }) : null;
  const [leadsAttention, openLeads, missingCount, jobs, urgent, prop, activeClients] = await Promise.all([
    leadBase ? prisma.lead.count({ where: { AND: [leadBase, { nextActionDate: { lt: toDbDate(today) } }] } }) : 0,
    leadBase ? prisma.lead.count({ where: leadBase }) : 0,
    seeClients
      ? prisma.client.count({
          where: { AND: [clientWhere(u), { deletedAt: null, status: "ACTIVE" }, { OR: [{ taxProfile: { ctRegistered: true }, fyEndMonth: null }, { taxProfile: { vatFrequency: { not: "NOT_REGISTERED" }, vatPeriodAnchor: null } }, { licenceNumber: { not: null }, licenceExpiry: null }] }] },
        })
      : 0,
    prisma.jobRun.findMany({ distinct: ["jobName"], orderBy: [{ jobName: "asc" }, { startedAt: "desc" }] }),
    seeObl ? listObligations(u, { view: "firm", status: "OPEN", dueTo: addDays(today, 7) }, 1, 15) : null,
    seeLeads ? proposalFigures(u) : null,
    seeClients ? prisma.client.count({ where: clientFilterWhere(u, { status: "ACTIVE" }) }) : null,
  ]);

  return (
    <>
      <PageHead title="Dashboard" sub={`${formatDate(today)} · exceptions first — every figure opens the matching list`} />

      {clientCount === 0 && (
        <section className="card mb-5 p-4">
          <h2 className="h2 mb-1">Add your clients to see their tax deadlines</h2>
          <p className="mb-3 max-w-3xl text-muted">VAT returns, Corporate Tax returns, licence renewals and engagement renewals are created automatically for every client from its VAT period, financial year-end and licence expiry. There are no clients yet, so there are no deadlines to show.</p>
          {access(u, "clients").edit && <div className="flex flex-wrap gap-2"><Link className="btn btn-primary" href="/clients/import">Import your client list</Link><Link className="btn" href="/clients/new">Add one client</Link></div>}
        </section>
      )}

      {c && <h2 className="h2 mb-2">Tax &amp; compliance</h2>}
      {c && (
        <section className="mb-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Stat label="Overdue" value={c.overdue} href="/obligations?view=firm&status=OVERDUE" tone={c.overdue ? "red" : undefined} />
          <Stat label="Due this week, no preparer" value={c.dueWeekNoPreparer} href={`/obligations?view=firm&status=OPEN&dueFrom=${c.today}&dueTo=${c.weekEnd}&unassigned=1`} tone={c.dueWeekNoPreparer ? "red" : undefined} />
          <Stat label="Unassigned (open)" value={c.unassigned} href="/obligations?view=firm&status=OPEN&unassigned=1" tone={c.unassigned ? "amber" : undefined} />
          <Stat label="Dates need review" value={c.needsReview} href="/obligations?view=firm&status=OPEN&needsReview=1" tone={c.needsReview ? "amber" : undefined} />
          <Stat label="Due in 7 days" value={c.dueWeek} href={`/obligations?view=firm&status=OPEN&dueFrom=${c.today}&dueTo=${c.weekEnd}`} />
          <Stat label="Mine, next 14 days" value={c.mine} href={`/obligations?view=mine&status=OPEN&dueTo=${addDays(today, 14)}`} />
        </section>
      )}
      {c && (
        <section className="mb-5 grid grid-cols-1 gap-3 md:grid-cols-3">
          {taxWindows.map((w, i) => (
            <Stat key={w.type} label={w.label} value={taxCounts[i]} href={`/obligations?view=firm&status=OPEN&type=${w.type}&dueFrom=${today}&dueTo=${w.to}`} />
          ))}
        </section>
      )}

      {(seeLeads || seeClients) && <h2 className="h2 mb-2">Clients &amp; sales</h2>}

      <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-7">
        {activeClients !== null && <Stat label="Active clients" value={activeClients} href="/clients?status=ACTIVE" />}
        {prop && <Stat label={`Open proposals · ${aed(prop.open.value)}`} value={prop.open.n} href="/proposals?status=OPEN" />}
        {prop && <Stat label="Proposal follow-ups due" value={prop.due.n} href="/proposals?status=ALL&followUp=due" tone={prop.due.n ? "red" : undefined} />}
        {prop && <Stat label={`Proposals won this month · ${aed(prop.won.value)}`} value={prop.won.n} href="/proposals?status=ACCEPTED&decided=month" tone={prop.won.n ? "green" : undefined} />}
        {seeLeads && <Stat label="Leads needing attention" value={leadsAttention} href="/leads?attention=1" tone={leadsAttention ? "red" : undefined} />}
        {seeLeads && <Stat label="Open leads" value={openLeads} href="/leads" />}
        {seeClients && <Stat label="Clients missing deadline data" value={missingCount} href="/reports/missing-data" tone={missingCount ? "amber" : undefined} />}
      </section>

      {urgent && (
        <section className="card mb-5 overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-3 py-2">
            <h2 className="h2">Tax &amp; compliance: overdue and due within 7 days</h2>
            <Link href={`/obligations?view=firm&status=OPEN&dueTo=${addDays(today, 7)}`} className="text-brand-accent hover:underline">All {urgent.total} →</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>Client</th><th>Obligation</th><th>Statutory</th><th>Internal target</th><th>Preparer</th><th>Status</th></tr></thead>
              <tbody>
                {urgent.rows.map((o) => (
                  <tr key={o.id} className={`bar-${tone(o, today)}`}>
                    <td><Link href={`/clients/${o.client.id}`}>{o.client.legalName}</Link></td>
                    <td><Link href={`/obligations/${o.id}`}>{TYPE_LABEL[o.type]} · {formatDate(o.periodEnd)}</Link></td>
                    <td className="tabular-nums">{formatDate(o.statutoryDueDate)}</td>
                    <td className="tabular-nums">{formatDate(o.internalTargetDate)}</td>
                    <td>{o.preparer?.name ?? <span className="chip t-red">Unassigned</span>}</td>
                    <td><StatusChip status={o.status} tone={tone(o, today)} overdue={isOverdue(o, today)} /></td>
                  </tr>
                ))}
                {urgent.rows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-muted">Nothing overdue or due this week.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {access(u, "settings").scope !== "none" && (
        <section className="card overflow-hidden">
          <div className="border-b border-line px-3 py-2"><h2 className="h2">Background jobs — last run</h2></div>
          <table className="tbl">
            <thead><tr><th>Job</th><th>Started</th><th>Status</th><th>Processed</th><th>Created / sent</th><th>Errors</th></tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}><td>{j.jobName}</td><td>{formatDateTime(j.startedAt)}</td><td><span className={`chip ${j.status === "FAILED" ? "t-red" : j.status === "RUNNING" ? "t-blue" : "t-green"}`}>{j.status}</span></td><td>{j.itemsProcessed}</td><td>{j.itemsCreated}</td><td>{j.errorCount}</td></tr>
              ))}
              {jobs.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-muted">No job has run yet. Start the worker: npm run worker</td></tr>}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
