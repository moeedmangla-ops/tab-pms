import Link from "next/link";
import { ProposalStatus } from "@prisma/client";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { access } from "@/lib/permissions";
import { listProposals, proposalFigures, ProposalFilters, STATUS_LABEL, STATUS_TONE, OUT_STATUSES } from "@/lib/services/proposals";
import { formatDate, fromDbDate, todayDubai } from "@/lib/dates";
import { Flash, PageHead, Pager, Stat, aed } from "@/components/ui";
import { SP, one, qs } from "@/lib/web";

export default async function Proposals({ searchParams }: { searchParams: SP }) {
  const u = await requireUser();
  const sp = await searchParams;
  const today = todayDubai();
  const p = { status: one(sp.status) ?? "OPEN", ownerId: one(sp.ownerId), q: one(sp.q), followUp: one(sp.followUp), decided: one(sp.decided) };
  const f: ProposalFilters = { status: p.status, ownerId: p.ownerId, q: p.q, followUp: p.followUp === "due" ? "due" : undefined, decided: p.decided === "month" ? "month" : undefined };
  const page = Number(one(sp.page) ?? 1);
  const [r, fig, owners] = await Promise.all([
    listProposals(u, f, page, 50),
    proposalFigures(u),
    prisma.user.findMany({ where: { ownedProposals: { some: {} } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const canEdit = access(u, "leads").edit;
  const month = new Date(`${today}T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });
  return (
    <>
      <PageHead title="Proposals" sub="Every fee proposal, its value and its next follow-up. A proposal with the client always has a follow-up date.">
        {canEdit && <Link className="btn btn-primary" href="/proposals/new">New proposal</Link>}
      </PageHead>
      <Flash sp={sp} />
      <section className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label={`Open proposals · ${aed(fig.open.value)}`} value={fig.open.n} href="/proposals?status=OPEN" />
        <Stat label="Follow-up due" value={fig.due.n} href="/proposals?status=ALL&followUp=due" tone={fig.due.n ? "red" : undefined} />
        <Stat label={`Won in ${month} · ${aed(fig.won.value)}`} value={fig.won.n} href="/proposals?status=ACCEPTED&decided=month" tone={fig.won.n ? "green" : undefined} />
        <Stat label={`Declined in ${month} · ${aed(fig.lost.value)}`} value={fig.lost.n} href="/proposals?status=DECLINED&decided=month" />
        <Stat label="Win rate, last 12 months" value={fig.winRate12 === null ? "—" : `${fig.winRate12}%`} href="/proposals?status=ALL" />
      </section>
      <form method="get" className="card mb-3 flex flex-wrap items-end gap-2 p-3">
        <label><span className="lbl">Search number, title, client or lead</span><input className="inp w-64" name="q" defaultValue={p.q} /></label>
        <label><span className="lbl">Status</span>
          <select className="sel" name="status" defaultValue={p.status}>
            <option value="OPEN">Open (draft, sent, negotiation)</option>
            <option value="ALL">All</option>
            {(Object.keys(STATUS_LABEL) as ProposalStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        </label>
        <label><span className="lbl">Owner</span><select className="sel" name="ownerId" defaultValue={p.ownerId ?? ""}><option value="">Anyone</option>{owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
        <label className="flex items-end gap-2 pb-1"><input type="checkbox" name="followUp" value="due" defaultChecked={p.followUp === "due"} /> Follow-up due</label>
        <button className="btn btn-primary">Apply</button><Link className="btn" href="/proposals">Reset</Link>
      </form>
      <section className="card overflow-hidden">
        <div className="flex justify-between border-b border-line px-3 py-2 text-muted"><span>{r.total} proposal(s)</span><span>Total first-year value <strong className="text-ink tabular-nums">{aed(r.value)}</strong> excl. VAT</span></div>
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Number</th><th>Proposal</th><th>For</th><th>Owner</th><th>Status</th><th className="text-right">First-year value</th><th>Next follow-up</th><th>Valid until</th></tr></thead>
            <tbody>
              {r.rows.map((x) => {
                const late = OUT_STATUSES.includes(x.status) && x.nextFollowUpDate && fromDbDate(x.nextFollowUpDate) <= today;
                const expired = ["DRAFT", "SENT", "NEGOTIATION"].includes(x.status) && fromDbDate(x.validUntil) < today;
                return (
                  <tr key={x.id} className={late ? "bar-red" : ""}>
                    <td className="font-mono text-[12px]"><Link href={`/proposals/${x.id}`}>{x.number}</Link></td>
                    <td className="max-w-[260px] truncate"><Link href={`/proposals/${x.id}`}>{x.title}</Link></td>
                    <td className="max-w-[220px] truncate">{x.client ? <Link href={`/clients/${x.client.id}`}>{x.client.legalName}</Link> : x.lead ? <><Link href={`/leads/${x.lead.id}`}>{x.lead.company ?? x.lead.name}</Link> <span className="chip t-blue">Lead</span></> : "—"}</td>
                    <td>{x.owner.name}</td>
                    <td><span className={`chip ${STATUS_TONE[x.status]}`}>{STATUS_LABEL[x.status]}</span>{expired && <span className="chip t-red ml-1">Expired</span>}</td>
                    <td className="text-right tabular-nums">{aed(x.firstYearValue)}</td>
                    <td className="whitespace-nowrap">{x.nextFollowUpDate ? (late ? <span className="chip t-red">{formatDate(x.nextFollowUpDate)}</span> : formatDate(x.nextFollowUpDate)) : "—"}</td>
                    <td className="whitespace-nowrap">{formatDate(x.validUntil)}</td>
                  </tr>
                );
              })}
              {r.rows.length === 0 && <tr><td colSpan={8} className="py-10 text-center text-muted">No proposals match. {canEdit && <Link href="/proposals/new" className="text-brand-accent">Create one</Link>}</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager total={r.total} page={r.page} pageSize={r.pageSize} href={(n) => `/proposals${qs(p, { page: String(n) })}`} />
      </section>
    </>
  );
}
