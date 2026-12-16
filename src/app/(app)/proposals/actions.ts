"use server";
import { redirect } from "next/navigation";
import { ProposalStatus } from "@prisma/client";
import { requireUser, clientIp } from "@/lib/auth";
import { act, errorMessage, str } from "@/lib/web";
import { acceptProposal, changeProposalStatus, createProposal, logFollowUp, updateProposal } from "@/lib/services/proposals";

import { PROPOSAL_MAX_LINES as MAX_LINES } from "@/lib/services/proposals";

function formToProposal(fd: FormData) {
  const forVal = str(fd, "for");
  const [kind, id] = forVal.split(":");
  const lines = [];
  for (let i = 0; i < MAX_LINES; i++) {
    const description = str(fd, `l${i}_description`);
    const fee = str(fd, `l${i}_fee`);
    if (!description && !fee) continue;
    lines.push({
      serviceLine: str(fd, `l${i}_serviceLine`),
      description,
      billingFrequency: str(fd, `l${i}_billingFrequency`),
      fee: fee || "0",
      quantity: str(fd, `l${i}_quantity`) || "1",
      discountPct: str(fd, `l${i}_discountPct`) || "0",
    });
  }
  return {
    title: str(fd, "title"),
    leadId: kind === "lead" ? id : "",
    clientId: kind === "client" ? id : "",
    ownerId: str(fd, "ownerId"),
    issueDate: str(fd, "issueDate"),
    validUntil: str(fd, "validUntil"),
    nextFollowUpDate: str(fd, "nextFollowUpDate"),
    nextFollowUpNote: str(fd, "nextFollowUpNote"),
    terms: str(fd, "terms"),
    notes: str(fd, "notes"),
    lines,
  };
}

export async function create(fd: FormData) {
  const u = await requireUser();
  let id = "";
  let err = "";
  try { id = (await createProposal(u, formToProposal(fd), await clientIp())).id; } catch (e) { err = errorMessage(e); }
  if (err) redirect(`/proposals/new?error=${encodeURIComponent(err)}${str(fd, "for") ? `&for=${encodeURIComponent(str(fd, "for"))}` : ""}`);
  redirect(`/proposals/${id}?ok=${encodeURIComponent("Proposal saved as a draft. Mark it as sent when it goes to the client.")}`);
}

export async function update(fd: FormData) {
  const u = await requireUser();
  const id = str(fd, "id");
  await act(`/proposals/${id}/edit`, async () => updateProposal(u, id, formToProposal(fd), await clientIp()), "Proposal saved", `/proposals/${id}`);
}

export async function setStatus(fd: FormData) {
  const u = await requireUser();
  const id = str(fd, "id");
  const to = str(fd, "to") as ProposalStatus;
  const label = { SENT: "Marked as sent", NEGOTIATION: "Moved to negotiation", DECLINED: "Marked as declined", WITHDRAWN: "Proposal withdrawn" }[to as string] ?? "Status updated";
  await act(`/proposals/${id}`, async () => changeProposalStatus(u, id, { to, nextFollowUpDate: str(fd, "nextFollowUpDate") || null, note: str(fd, "note") || null, reason: str(fd, "reason") || null }, await clientIp()), label);
}

export async function followUp(fd: FormData) {
  const u = await requireUser();
  const id = str(fd, "id");
  await act(`/proposals/${id}`, async () => logFollowUp(u, id, { note: str(fd, "note"), nextFollowUpDate: str(fd, "nextFollowUpDate"), nextFollowUpNote: str(fd, "nextFollowUpNote") || null }, await clientIp()), "Follow-up logged");
}

export async function accept(fd: FormData) {
  const u = await requireUser();
  const id = str(fd, "id");
  let clientId = "";
  let err = "";
  try {
    clientId = await acceptProposal(u, id, { clientCode: str(fd, "clientCode") || undefined, legalName: str(fd, "legalName") || undefined, contractStart: str(fd, "contractStart"), partnerId: str(fd, "partnerId"), managerId: str(fd, "managerId"), preparerId: str(fd, "preparerId") }, await clientIp());
  } catch (e) { err = errorMessage(e); }
  if (err) redirect(`/proposals/${id}?error=${encodeURIComponent(err)}`);
  redirect(`/clients/${clientId}?tab=services&ok=${encodeURIComponent("Proposal accepted. Its services are set up and deadlines are generated. Check the year-end, VAT and licence details so every deadline appears.")}`);
}
