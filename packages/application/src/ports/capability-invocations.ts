import type { ProductAuthorityFence } from "@himawari-agent/domain";
import type { AuthorityFence } from "./persistence.js";

export interface CapabilityInvocationAuthority {
  readonly product: ProductAuthorityFence;
  readonly lease: AuthorityFence;
}
