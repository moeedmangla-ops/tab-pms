import { notFound, redirect } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { proposalWhere, lineAmount } from "@/lib/services/proposals";
import { getSettings } from "@/lib/settings";
import { formatDate, toDbDate, todayDubai } from "@/lib/dates";
import { SERVICE_LABEL } from "@/components/ui";
import { PrintButton } from "./PrintButton";

export const dynamic = "force-dynamic";
const FREQ = { MONTHLY: "per month", QUARTERLY: "per quarter", ANNUAL: "per year", ONE_OFF: "one-off" } as const;
const money = (n: number) => n.toLocaleString("en-AE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Client-facing proposal on the firm's letterhead. Print or "Save as PDF" from the browser. */
export default async function PrintProposal({ params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) redirect("/login");
  const { id } = await params;
  const p = await prisma.proposal.findFirst({
    where: { AND: [{ id }, proposalWhere(u)] },
    include: { lines: { orderBy: { sortOrder: "asc" } }, owner: true, lead: true, client: { include: { contacts: { where: { deletedAt: null, isPrimary: true }, take: 1 } } } },
  });
  if (!p) notFound();
  const s = await getSettings();
  const today = todayDubai();
  const vat = await prisma.vatRate.findFirst({ where: { code: "STANDARD", effectiveFrom: { lte: toDbDate(today) }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: toDbDate(today) } }] }, orderBy: { effectiveFrom: "desc" } });
  const vatRate = vat ? Number(vat.rate) : null;
  const toName = p.client?.legalName ?? p.lead?.company ?? p.lead?.name ?? "";
  const attn = p.client?.contacts[0]?.name ?? (p.lead?.company ? p.lead.name : null);
  const recurring = p.lines.filter((l) => l.billingFrequency !== "ONE_OFF");
  const oneOff = p.lines.filter((l) => l.billingFrequency === "ONE_OFF");
  const first = Number(p.firstYearValue);
  const vatAmt = vatRate !== null ? Math.round(first * vatRate) / 100 : 0;
  const Rows = ({ rows }: { rows: typeof p.lines }) => (
    <>
      {rows.map((l) => {
        const amt = lineAmount({ fee: Number(l.fee), quantity: Number(l.quantity), discountPct: Number(l.discountPct), billingFrequency: l.billingFrequency });
        return (
          <tr key={l.id}>
            <td><strong>{SERVICE_LABEL[l.serviceLine]}</strong><br /><span className="muted">{l.description}</span></td>
            <td>{FREQ[l.billingFrequency]}</td>
            <td className="num">{money(Number(l.fee))}{Number(l.quantity) !== 1 ? ` × ${Number(l.quantity)}` : ""}{Number(l.discountPct) ? <><br /><span className="muted">less {Number(l.discountPct)}%</span></> : null}</td>
            <td className="num">{money(amt)}</td>
          </tr>
        );
      })}
    </>
  );
  return (
    <div className="sheet">
      <style>{`
        body { background: #e9ecef; }
        .sheet { max-width: 820px; margin: 24px auto; background: #fff; color: #1d2430; padding: 48px 56px; font-size: 13px; line-height: 1.55; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
        .bar { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; border-bottom: 3px solid #43c6ae; padding-bottom: 16px; margin-bottom: 24px; }
        .firm { font-size: 20px; font-weight: 700; color: #0c1e31; letter-spacing: -.01em; }
        .tag { color: #159bb5; font-size: 11.5px; }
        .muted { color: #5b6573; }
        h1 { font-size: 22px; margin: 0 0 4px; color: #0c1e31; }
        h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #159bb5; margin: 28px 0 8px; }
        table { width: 100%; border-collapse: collapse; }
        th { text-align: left; font-size: 11.5px; color: #5b6573; border-bottom: 1px solid #cfd6de; padding: 6px 8px; }
        td { border-bottom: 1px solid #e6eaef; padding: 8px; vertical-align: top; }
        .num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
        .tot td { border: 0; padding: 4px 8px; } .tot .grand td { border-top: 2px solid #0c1e31; font-weight: 700; padding-top: 8px; }
        .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 8px; }
        .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 40px; } .sign div { border-top: 1px solid #5b6573; padding-top: 6px; font-size: 12px; color: #5b6573; }
        .actions { max-width: 820px; margin: 16px auto 0; display: flex; justify-content: flex-end; gap: 8px; }
        @media print { body { background: #fff; } .sheet { box-shadow: none; margin: 0; padding: 0; max-width: none; } .actions { display: none; } @page { margin: 16mm; } }
      `}</style>
      <div className="actions"><PrintButton /></div>
      <div className="bar">
        <div><div className="firm">TAB Consultants</div><div className="tag">Where Strategy Drives Measurable Growth</div></div>
        <div className="muted" style={{ textAlign: "right", fontSize: 12 }}>{s["firm.address"]}{s["firm.trn"] ? <><br />TRN {s["firm.trn"]}</> : null}</div>
      </div>
      <div className="meta">
        <div><div className="muted">Prepared for</div><strong>{toName}</strong>{attn ? <><br />Attn: {attn}</> : null}</div>
        <div style={{ textAlign: "right" }}><div className="muted">Proposal</div><strong>{p.number}</strong><br />Date {formatDate(p.issueDate)}<br />Valid until {formatDate(p.validUntil)}</div>
      </div>
      <h1>{p.title}</h1>
      <p className="muted">Prepared by {p.owner.name}, TAB Consultants</p>

      {recurring.length > 0 && (<><h2>Ongoing services</h2><table><thead><tr><th>Service</th><th>Billing</th><th className="num">Fee (AED)</th><th className="num">Amount (AED)</th></tr></thead><tbody><Rows rows={recurring} /></tbody></table></>)}
      {oneOff.length > 0 && (<><h2>One-off services</h2><table><thead><tr><th>Service</th><th>Billing</th><th className="num">Fee (AED)</th><th className="num">Amount (AED)</th></tr></thead><tbody><Rows rows={oneOff} /></tbody></table></>)}

      <h2>Summary</h2>
      <table className="tot"><tbody>
        {recurring.length > 0 && <tr><td>Ongoing services, per year</td><td className="num">AED {money(Number(p.recurringAnnualValue))}</td></tr>}
        {oneOff.length > 0 && <tr><td>One-off services</td><td className="num">AED {money(Number(p.oneOffValue))}</td></tr>}
        <tr><td>First-year total excluding VAT</td><td className="num">AED {money(first)}</td></tr>
        {vatRate !== null && <tr><td>VAT at {vatRate}%</td><td className="num">AED {money(vatAmt)}</td></tr>}
        {vatRate !== null && <tr className="grand"><td>First-year total including VAT</td><td className="num">AED {money(first + vatAmt)}</td></tr>}
      </tbody></table>

      {p.terms && (<><h2>Terms</h2><p style={{ whiteSpace: "pre-line" }}>{p.terms}</p></>)}
      <div className="sign"><div>For TAB Consultants — {p.owner.name}</div><div>Accepted for {toName} — name, signature, date</div></div>
    </div>
  );
}
