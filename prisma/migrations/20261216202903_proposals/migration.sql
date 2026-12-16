-- CreateEnum
CREATE TYPE "public"."ProposalStatus" AS ENUM ('DRAFT', 'SENT', 'NEGOTIATION', 'ACCEPTED', 'DECLINED', 'WITHDRAWN');

-- AlterEnum
ALTER TYPE "public"."ReminderTrack" ADD VALUE 'PROPOSAL_FOLLOW_UP';

-- CreateTable
CREATE TABLE "public"."proposal" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "leadId" TEXT,
    "clientId" TEXT,
    "ownerId" TEXT NOT NULL,
    "status" "public"."ProposalStatus" NOT NULL DEFAULT 'DRAFT',
    "issueDate" DATE NOT NULL,
    "validUntil" DATE NOT NULL,
    "nextFollowUpDate" DATE,
    "nextFollowUpNote" TEXT,
    "currency" TEXT NOT NULL DEFAULT 'AED',
    "recurringAnnualValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "oneOffValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "firstYearValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "terms" TEXT,
    "notes" TEXT,
    "sentAt" TIMESTAMPTZ,
    "decidedAt" TIMESTAMPTZ,
    "closeReason" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,
    "deletedAt" TIMESTAMPTZ,

    CONSTRAINT "proposal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."proposal_line" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "serviceLine" "public"."ServiceLine" NOT NULL,
    "description" TEXT NOT NULL,
    "billingFrequency" "public"."BillingFrequency" NOT NULL,
    "fee" DECIMAL(14,2) NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL DEFAULT 1,
    "discountPct" DECIMAL(5,2) NOT NULL DEFAULT 0,

    CONSTRAINT "proposal_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."proposal_event" (
    "id" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT,
    "kind" TEXT NOT NULL,
    "note" TEXT,
    "nextFollowUpDate" DATE,

    CONSTRAINT "proposal_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proposal_number_key" ON "public"."proposal"("number");

-- CreateIndex
CREATE INDEX "proposal_status_nextFollowUpDate_idx" ON "public"."proposal"("status", "nextFollowUpDate");

-- CreateIndex
CREATE INDEX "proposal_ownerId_status_idx" ON "public"."proposal"("ownerId", "status");

-- CreateIndex
CREATE INDEX "proposal_leadId_idx" ON "public"."proposal"("leadId");

-- CreateIndex
CREATE INDEX "proposal_clientId_idx" ON "public"."proposal"("clientId");

-- CreateIndex
CREATE INDEX "proposal_decidedAt_idx" ON "public"."proposal"("decidedAt");

-- CreateIndex
CREATE INDEX "proposal_line_proposalId_idx" ON "public"."proposal_line"("proposalId");

-- CreateIndex
CREATE INDEX "proposal_event_proposalId_at_idx" ON "public"."proposal_event"("proposalId", "at");

-- AddForeignKey
ALTER TABLE "public"."proposal" ADD CONSTRAINT "proposal_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "public"."lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."proposal" ADD CONSTRAINT "proposal_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "public"."client"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."proposal" ADD CONSTRAINT "proposal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "public"."user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."proposal_line" ADD CONSTRAINT "proposal_line_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "public"."proposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."proposal_event" ADD CONSTRAINT "proposal_event_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "public"."proposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───── Proposal rules enforced in the database ─────
-- A proposal is for a lead or for a client.
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_has_recipient"
  CHECK ("leadId" IS NOT NULL OR "clientId" IS NOT NULL);
-- A proposal that is out with the prospect always has a next follow-up date.
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_open_requires_follow_up"
  CHECK ("status" NOT IN ('SENT','NEGOTIATION') OR "nextFollowUpDate" IS NOT NULL);
-- Declined and withdrawn proposals record why.
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_closed_requires_reason"
  CHECK ("status" NOT IN ('DECLINED','WITHDRAWN') OR "closeReason" IS NOT NULL);
ALTER TABLE "proposal" ADD CONSTRAINT "proposal_valid_after_issue"
  CHECK ("validUntil" >= "issueDate");
-- Soft delete only; history is append-only.
CREATE TRIGGER proposal_no_delete BEFORE DELETE ON "proposal" FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER proposal_event_no_update BEFORE UPDATE OR DELETE ON "proposal_event" FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
