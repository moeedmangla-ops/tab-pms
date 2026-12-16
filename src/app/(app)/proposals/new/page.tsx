import { requireUser } from "@/lib/auth";
import { requirePermission } from "@/lib/permissions";
import { Flash, PageHead } from "@/components/ui";
import { SP, one } from "@/lib/web";
import { ProposalForm } from "../ProposalForm";
import { proposalFormOptions } from "../options";
import { create } from "../actions";

export default async function NewProposal({ searchParams }: { searchParams: SP }) {
  const u = await requireUser();
  requirePermission(u, "leads", "edit");
  const sp = await searchParams;
  const o = await proposalFormOptions(u);
  const defaultFor = one(sp.for) ?? (one(sp.leadId) ? `lead:${one(sp.leadId)}` : one(sp.clientId) ? `client:${one(sp.clientId)}` : undefined);
  return (
    <>
      <PageHead title="New proposal" sub="Saved as a draft. You mark it as sent when it goes to the client." />
      <Flash sp={sp} />
      <ProposalForm action={create} {...o} defaultOwner={u.id} defaultFor={defaultFor} submit="Save draft" />
    </>
  );
}
