import type { PurchaseRecords } from "../../apps/agent-service/src/production-purchases.js";

const unexpected = async (): Promise<never> => {
  throw new Error("UNEXPECTED_PAYMENT");
};

export const NO_PURCHASES: PurchaseRecords = {
  read: async () => undefined,
  press: unexpected,
  settle: unexpected,
};

export const NO_PAYMENT_HOOKS = {
  approvePayment: unexpected,
  settlePayment: unexpected,
  confirmPayment: unexpected,
};
