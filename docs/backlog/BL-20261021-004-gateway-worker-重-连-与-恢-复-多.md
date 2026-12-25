---
status: "active"
document_type: "backlog"
record_id: "BL-20261021-004"
record_state: "open"
date: "2026-10-21"
updated: "2026-12-22"
priority: "normal"
item_type: "test-gap"
source_idea: ""
review_after: ""
promoted_to: ""
result: ""
reason: ""
supersedes: ""
superseded_by: ""
---
# 多台设备连着同一个服务时，一台断开不影响其余设备的测试

## Summary

按 [ADR 0063](../adr/0063-test-value-gate-speed-budget-hygiene.md) 的“改重试、超时、重连必有多个控制端的测试”：现有重连测试都是单连接。补一个集成测试：两台以上设备的长连接连着同一个 Agent 服务，其中一台停止响应或断开，断言其余设备的消息、订阅和同意卡片不受影响。

## Origin

- Captured directly.

## Notes

- Add evidence, constraints, and decisions here as the item is reviewed.
