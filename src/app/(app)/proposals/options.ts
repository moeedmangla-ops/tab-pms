import "server-only";
import { prisma } from "@/lib/db";
import { Actor, access, clientWhere, leadWhere } from "@/lib/permissions";

/** Choices for the proposal form, limited to what the actor may see. */
export async function proposalFormOptions(actor: Actor) {
  const [leads, clients, owners] = await Promise.all([
    prisma.lead.findMany({ where: { AND: [leadWhere(actor), { deletedAt: null, stage: { notIn: ["WON", "LOST"] } }] }, select: { id: true, name: true, company: true }, orderBy: { createdAt: "desc" }, take: 500 }),
    access(actor, "clients").scope === "none" ? Promise.resolve([]) : prisma.client.findMany({ where: { AND: [clientWhere(actor), { deletedAt: null, status: { not: "ARCHIVED" } }] }, select: { id: true, legalName: true, clientCode: true }, orderBy: { legalName: "asc" }, take: 2000 }),
    prisma.user.findMany({ where: { isActive: true, role: { key: { not: "READ_ONLY" } } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return {
    leads: leads.map((l) => ({ id: l.id, label: l.company ? `${l.company} — ${l.name}` : l.name })),
    clients: clients.map((c) => ({ id: c.id, label: `${c.legalName} (${c.clientCode})` })),
    owners: owners.map((o) => ({ id: o.id, label: o.name })),
  };
}
