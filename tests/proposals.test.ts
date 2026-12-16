import { describe, expect, it } from "vitest";
import { computeTotals, lineAmount, validateProposalTransition } from "../src/lib/services/proposals";

describe("proposal values", () => {
  it("annualises recurring fees and counts one-off fees once", () => {
    const t = computeTotals([
      { billingFrequency: "MONTHLY", fee: 2500, quantity: 1, discountPct: 0 },   // 30,000 a year
      { billingFrequency: "QUARTERLY", fee: 9000, quantity: 1, discountPct: 0 }, // 36,000 a year
      { billingFrequency: "ANNUAL", fee: 42000, quantity: 1, discountPct: 0 },   // 42,000 a year
      { billingFrequency: "ONE_OFF", fee: 25000, quantity: 1, discountPct: 10 }, // 22,500 once
    ]);
    expect(t.recurringAnnualValue).toBe(108000);
    expect(t.oneOffValue).toBe(22500);
    expect(t.firstYearValue).toBe(130500);
  });
  it("applies quantity and discount per line, rounded to fils", () => {
    expect(lineAmount({ billingFrequency: "ANNUAL", fee: 1234.56, quantity: 3, discountPct: 12.5 })).toBe(3240.72);
  });
  it("an empty proposal is worth nothing", () => {
    expect(computeTotals([])).toEqual({ recurringAnnualValue: 0, oneOffValue: 0, firstYearValue: 0 });
  });
});

describe("proposal status rules", () => {
  const ok = { nextFollowUpDate: "2026-12-20", lineCount: 2 };
  it("sending needs a follow-up date and at least one service", () => {
    expect(validateProposalTransition("DRAFT", "SENT", { ...ok, nextFollowUpDate: null })).toMatch(/follow-up/);
    expect(validateProposalTransition("DRAFT", "SENT", { ...ok, lineCount: 0 })).toMatch(/service/);
    expect(validateProposalTransition("DRAFT", "SENT", ok)).toBeNull();
  });
  it("negotiation only after sending", () => {
    expect(validateProposalTransition("DRAFT", "NEGOTIATION", ok)).toMatch(/sent first/);
    expect(validateProposalTransition("SENT", "NEGOTIATION", ok)).toBeNull();
  });
  it("declining or withdrawing needs a reason", () => {
    expect(validateProposalTransition("SENT", "DECLINED", ok)).toMatch(/reason/);
    expect(validateProposalTransition("SENT", "DECLINED", { ...ok, reason: "Price" })).toBeNull();
    expect(validateProposalTransition("DRAFT", "WITHDRAWN", { ...ok, reason: "Client went quiet" })).toBeNull();
  });
  it("closed proposals cannot change and nothing goes back to draft", () => {
    expect(validateProposalTransition("ACCEPTED", "SENT", ok)).toMatch(/closed/);
    expect(validateProposalTransition("DECLINED", "NEGOTIATION", ok)).toMatch(/closed/);
    expect(validateProposalTransition("SENT", "DRAFT", ok)).toMatch(/Draft/);
  });
});
