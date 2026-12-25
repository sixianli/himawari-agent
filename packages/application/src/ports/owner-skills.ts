import type { OwnerRuleScope } from "./owner-rules.js";

export type OwnerSkillSource = "owner_asked" | "self_proposed" | "imported";

export interface OwnerSkill {
  readonly id: string;
  readonly name: string;
  readonly currentVersion: number | null;
  readonly enabled: boolean;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OwnerSkillVersion {
  readonly skillId: string;
  readonly version: number;
  readonly contentRef: string;
  readonly digest: string;
  readonly source: OwnerSkillSource;
  readonly evidenceRef: string;
  readonly runId: string;
  readonly toolCallId: string;
  readonly createdAt: string;
}

export interface SkillReadCount {
  readonly name: string;
  readonly reads: number;
  readonly lastReadAt: string;
}

export interface OwnerSkillStorePort {
  list(input: OwnerRuleScope): Promise<readonly OwnerSkill[]>;
  read(input: OwnerRuleScope & { readonly id: string }): Promise<OwnerSkill | undefined>;
  listVersions(
    input: OwnerRuleScope & { readonly id: string },
  ): Promise<readonly OwnerSkillVersion[]>;
  readVersion(
    input: OwnerRuleScope & { readonly id: string; readonly version: number },
  ): Promise<OwnerSkillVersion | undefined>;
  versionsOfRuns(
    input: OwnerRuleScope & { readonly runIds: readonly string[] },
  ): Promise<readonly OwnerSkillVersion[]>;
  saveVersion(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly name: string;
      readonly expectedRevision: number | null;
      readonly contentRef: string;
      readonly digest: string;
      readonly source: OwnerSkillSource;
      readonly evidenceRef: string;
      readonly runId: string;
      readonly toolCallId: string;
      readonly now: string;
    },
  ): Promise<{ readonly skill: OwnerSkill; readonly version: OwnerSkillVersion }>;
  set(
    input: OwnerRuleScope & {
      readonly id: string;
      readonly name: string;
      readonly expectedRevision: number | null;
      readonly currentVersion: number | null;
      readonly enabled: boolean;
      readonly now: string;
    },
  ): Promise<OwnerSkill>;
  remove(
    input: OwnerRuleScope & { readonly id: string; readonly expectedRevision: number },
  ): Promise<boolean>;
  recordRead(
    input: OwnerRuleScope & {
      readonly name: string;
      readonly version: number | null;
      readonly runId: string;
      readonly toolCallId: string;
      readonly now: string;
    },
  ): Promise<void>;
  readCounts(
    input: OwnerRuleScope & { readonly before: string | null },
  ): Promise<readonly SkillReadCount[]>;
}
