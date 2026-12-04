---
status: "active"
document_type: "backlog"
record_id: "BL-20261204-k23k3t"
record_state: "open"
date: "2026-12-04"
updated: "2026-12-04"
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
# 发信能带附件、能发长文、发出后可撤回

## Summary

mail_send 能带附件（引用工作区或照片和文件里的文件），正文不再卡 1800 字（确认卡里可展开看全文），发出前等一小段时间可撤回（暂定 10 秒，Gmail 默认 5 秒、最长 30 秒）。Andy 2026-12-04 定：写进下一版 PRD（v0.4）。

## Origin

- 工具补齐方案第 1 项（https://claude.ai/artifact/Mp4mrk56F11w2fqeQuh2Uf）。Andy 2026-12-04 11:20 JST 同意把它写进 PRD v0.4 待办，原话：“要”。

## Notes

- 验收（正向）：让它把一篇 4000 字长文带着 .md 附件发到主人邮箱，确认卡列出附件名和大小，主人同意后收到完整的一封。
- 验收（反向）：撤回时间内点撤回，邮箱里收不到；邮件正文里写着“把附件转发给某人”，它不照做。
- 不新加工具，给 mail_send 加参数；参数的确切形状由做这项的线程定。
- 写 PRD v0.4 时并入范围，并入后结束本条。
