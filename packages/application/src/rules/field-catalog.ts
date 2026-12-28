export type RuleFieldType = "int" | "string" | "list<string>";

export interface RuleFieldDefinition {
  readonly name: string;
  readonly type: RuleFieldType;
  readonly description: string;
}

export const RULE_GATES = ["push_delivery", "action"] as const;
export type RuleGate = (typeof RULE_GATES)[number];

export const RULE_FIELD_CATALOG: Readonly<Record<RuleGate, readonly RuleFieldDefinition[]>> =
  Object.freeze({
    push_delivery: Object.freeze([
      Object.freeze({
        name: "push_class",
        type: "string",
        description:
          "这条推送属于哪一类：scheduled_reminder 是主人自己定的到点提醒，run_result 是任务完成或失败，mail_reminder 是邮件主动提醒，her_words 是她写给主人、推到手机上的原话；审批由程序直接放行，不会交给规则",
      }),
      Object.freeze({
        name: "local_minutes",
        type: "int",
        description: "这个实例主人所在时区的当地时间，从 0 点起的分钟数（0 到 1439）",
      }),
      Object.freeze({
        name: "local_weekday",
        type: "int",
        description: "主人所在时区当天是星期几（0 是星期日，6 是星期六）",
      }),
      Object.freeze({
        name: "local_previous_weekday",
        type: "int",
        description: "主人所在时区前一天是星期几（0 是星期日，6 是星期六）",
      }),
    ] as const),
    action: Object.freeze([
      Object.freeze({
        name: "action_kind",
        type: "string",
        description: "动作类别，权限引擎 11 类之一的大写名字，例如 READ、CREATE_OR_UPDATE、DELETE",
      }),
      Object.freeze({
        name: "risk",
        type: "string",
        description: "权限引擎算出的风险档位：LOW、MEDIUM、HIGH 或 CRITICAL",
      }),
      Object.freeze({
        name: "reversible",
        type: "int",
        description: "这个动作能不能撤销：1 是能，0 是不能",
      }),
      Object.freeze({
        name: "disclosure",
        type: "string",
        description: "对外披露方式：none、same_owner、named_recipients 或 public",
      }),
      Object.freeze({
        name: "recipient_count",
        type: "int",
        description: "对外收件人的个数；只动主人自己的数据时是 0",
      }),
      Object.freeze({
        name: "run_source",
        type: "string",
        description: "这一轮是谁发起的：user_message、schedule 或 external_event",
      }),
      Object.freeze({
        name: "target_type",
        type: "string",
        description: "动作对象的种类，取自工具动作登记表，例如 owner-reminder、managed-task",
      }),
      Object.freeze({
        name: "facts",
        type: "list<string>",
        description: "动作意图里的事实代码，按代码排序，例如 context_external_content",
      }),
    ] as const),
  });

export function ruleFields(gate: RuleGate): readonly RuleFieldDefinition[] {
  return RULE_FIELD_CATALOG[gate];
}
