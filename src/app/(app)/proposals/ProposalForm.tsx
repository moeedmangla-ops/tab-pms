import { BillingFrequency, Proposal, ProposalLine, ServiceLine } from "@prisma/client";
import { fromDbDate } from "@/lib/dates";
import { DEFAULT_TERMS, defaultDates } from "@/lib/services/proposals";
import { Field, SERVICE_LABEL } from "@/components/ui";
import { PROPOSAL_MAX_LINES as MAX_LINES } from "@/lib/services/proposals";

const FREQ: Record<BillingFrequency, string> = { MONTHLY: "per month", QUARTERLY: "per quarter", ANNUAL: "per year", ONE_OFF: "one-off" };

type Opt = { id: string; label: string };

export function ProposalForm({ action, p, lines, leads, clients, owners, defaultOwner, defaultFor, submit }: {
  action: (fd: FormData) => Promise<void>;
  p?: Proposal;
  lines?: ProposalLine[];
  leads: Opt[];
  clients: Opt[];
  owners: Opt[];
  defaultOwner: string;
  defaultFor?: string;
  submit: string;
}) {
  const dd = defaultDates();
  const forValue = p ? (p.clientId ? `client:${p.clientId}` : `lead:${p.leadId}`) : defaultFor ?? "";
  const rows = Array.from({ length: MAX_LINES }, (_, i) => lines?.[i]);
  return (
    <form action={action} className="space-y-4">
      {p && <input type="hidden" name="id" value={p.id} />}
      <section className="card grid gap-3 p-4 md:grid-cols-4">
        <Field label="Proposal title *" className="md:col-span-2"><input className="inp w-full" name="title" required defaultValue={p?.title} placeholder="e.g. VAT and bookkeeping services 2027" /></Field>
        <Field label="For (lead or client) *" className="md:col-span-2">
          <select className="sel w-full" name="for" required defaultValue={forValue}>
            <option value="">Choose…</option>
            {leads.length > 0 && <optgroup label="Leads (prospects)">{leads.map((l) => <option key={l.id} value={`lead:${l.id}`}>{l.label}</option>)}</optgroup>}
            {clients.length > 0 && <optgroup label="Existing clients">{clients.map((c) => <option key={c.id} value={`client:${c.id}`}>{c.label}</option>)}</optgroup>}
          </select>
        </Field>
        <Field label="Owner *"><select className="sel w-full" name="ownerId" defaultValue={p?.ownerId ?? defaultOwner}>{owners.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></Field>
        <Field label="Issue date *"><input className="inp w-full" type="date" name="issueDate" required defaultValue={p ? fromDbDate(p.issueDate) : dd.issueDate} /></Field>
        <Field label="Valid until *"><input className="inp w-full" type="date" name="validUntil" required defaultValue={p ? fromDbDate(p.validUntil) : dd.validUntil} /></Field>
        <Field label="Next follow-up"><input className="inp w-full" type="date" name="nextFollowUpDate" defaultValue={p?.nextFollowUpDate ? fromDbDate(p.nextFollowUpDate) : dd.nextFollowUpDate} /></Field>
        <Field label="Planned follow-up" className="md:col-span-4"><input className="inp w-full" name="nextFollowUpNote" defaultValue={p?.nextFollowUpNote ?? ""} placeholder="e.g. Call the director to walk through the fees" /></Field>
      </section>

      <section className="card overflow-hidden">
        <div className="border-b border-line px-3 py-2"><h2 className="h2">Services and fees</h2><p className="text-[12px] text-muted">Fees exclude VAT. Recurring fees count over a full year in the proposal value; one-off fees count once. Leave unused rows empty.</p></div>
        <div className="overflow-x-auto">
          <table className="tbl">
            <thead><tr><th>Service</th><th>Description *</th><th>Billing</th><th>Fee (AED)</th><th>Qty</th><th>Discount %</th></tr></thead>
            <tbody>
              {rows.map((l, i) => (
                <tr key={i}>
                  <td><select className="sel w-[150px]" name={`l${i}_serviceLine`} defaultValue={l?.serviceLine ?? "VAT"} aria-label={`Service ${i + 1}`}>{Object.values(ServiceLine).map((s) => <option key={s} value={s}>{SERVICE_LABEL[s]}</option>)}</select></td>
                  <td><input className="inp w-full min-w-[220px]" name={`l${i}_description`} defaultValue={l?.description ?? ""} aria-label={`Description ${i + 1}`} placeholder={i === 0 ? "Quarterly VAT return preparation and filing" : ""} /></td>
                  <td><select className="sel w-[120px]" name={`l${i}_billingFrequency`} defaultValue={l?.billingFrequency ?? "ANNUAL"} aria-label={`Billing ${i + 1}`}>{Object.values(BillingFrequency).map((f) => <option key={f} value={f}>{FREQ[f]}</option>)}</select></td>
                  <td><input className="inp w-[110px] text-right" type="number" min={0} step="0.01" name={`l${i}_fee`} defaultValue={l ? String(l.fee) : ""} aria-label={`Fee ${i + 1}`} /></td>
                  <td><input className="inp w-[64px] text-right" type="number" min={0.01} step="0.01" name={`l${i}_quantity`} defaultValue={l ? String(l.quantity) : "1"} aria-label={`Quantity ${i + 1}`} /></td>
                  <td><input className="inp w-[72px] text-right" type="number" min={0} max={100} step="0.01" name={`l${i}_discountPct`} defaultValue={l ? String(l.discountPct) : "0"} aria-label={`Discount ${i + 1}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details className="px-3 py-2 text-[12px] text-muted"><summary className="cursor-pointer text-brand-accent">Need more rows?</summary>Up to {MAX_LINES} services fit on one proposal. All rows are listed above; empty ones are ignored.</details>
      </section>

      <section className="card grid gap-3 p-4 md:grid-cols-2">
        <Field label="Terms (shown on the proposal)"><textarea className="inp w-full" rows={5} name="terms" defaultValue={p?.terms ?? DEFAULT_TERMS} /></Field>
        <Field label="Internal notes (not shown to the client)"><textarea className="inp w-full" rows={5} name="notes" defaultValue={p?.notes ?? ""} /></Field>
      </section>
      <button className="btn btn-primary">{submit}</button>
    </form>
  );
}
