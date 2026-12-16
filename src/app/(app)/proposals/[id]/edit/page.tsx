import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canEditLead } from "@/lib/permissions";
import { proposalWhere, CLOSED_STATUSES } from "@/lib/services/proposals";
import { Flash, PageHead } from "@/components/ui";
import { SP } from "@/lib/web";
import { ProposalForm } from "../../ProposalForm";
import { proposalFormOptions } from "../../options";
import { update } from "../../actions";

export default async function EditProposal({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SP }) {
  const u = await requireUser();
  const { id } = await params;
  const p = await prisma.proposal.findFirst({ where: { AND: [{ id }, proposalWhere(u)] }, include: { lines: { orderBy: { sortOrder: "asc" } } } });
  if (!p || !canEditLead(u, p.ownerId) || CLOSED_STATUSES.includes(p.status)) notFound();
  const o = await proposalFormOptions(u);
  return (
    <>
      <PageHead title={`Edit ${p.number}`} sub="Changes are recorded in the proposal's history." />
      <Flash sp={await searchParams} />
      <ProposalForm action={update} p={p} lines={p.lines} {...o} defaultOwner={p.ownerId} submit="Save changes" />
    </>
  );
}
