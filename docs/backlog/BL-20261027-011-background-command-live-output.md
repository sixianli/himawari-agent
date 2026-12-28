---
status: "active"
document_type: "backlog"
record_id: "BL-20261027-011"
record_state: "open"
date: "2026-10-27"
updated: "2026-12-22"
priority: "normal"
item_type: "feature"
source_idea: ""
review_after: ""
promoted_to: ""
result: ""
reason: ""
supersedes: ""
superseded_by: ""
---
# 后台命令运行中就能看到已有输出

## Summary

超过等待时间的 bash 命令会转入后台（[ADR 0299](../adr/0299-tool-calls-and-command-lifecycle.md#long-commands)），但主人电脑里的命令只在结束时才把输出交回来：`packages/runtime-sandbox/src/user-computer/manager.ts` 的 `run` 收完全部输出才返回。所以转后台那一刻和运行期间，模型读不到已经打印的输出，分不清“安静地跑”和“卡住了”。Claude Code 和 Codex 都在转后台时给出已有输出。要做的是让电脑管理把命令输出边跑边交回来，存成可分页的记录，`background_task_output` 在命令运行中就能读。

## Origin

- Captured directly.

## Notes

- Add evidence, constraints, and decisions here as the item is reviewed.
