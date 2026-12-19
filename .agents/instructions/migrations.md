<a id="database-migrations"></a>
# 数据库迁移怎么写

决定和理由见 [ADR 0265](../../docs/adr/0265-migrations-get-unique-ids-and-merge-in-any-order.md)；`npm run check:migration-conflicts`（`npm run check` 的一步）拦改动或删掉已有迁移、`ATTACH`、`VACUUM` 这类危险语句，并把 main 和本分支的迁移按任意顺序重放，冲突就报 `MIGRATION_CONFLICT`。

<a id="rules"></a>
## 规则

- 新迁移一律用 `npm run migration:new -- <蛇形名字>` 生成，不手写编号、不改已有迁移文件。
- 只加不改：建新表、新索引、新触发器、往参照表插行。改已有的表，在同名 `<时间戳>_<名字>.meta.json` 里写 `{"alters":["表名"]}`。
- 改已有列的约束只能照 SQLite 官方的 12 步重建表（<https://www.sqlite.org/lang_altertable.html#otheralter>），meta.json 同时写 `"alters"` 和 `"rebuilds":["表名"]`；不写 `rebuilds` 时外键开着，删旧表会连带删掉子表的行，所以迁移引擎会拒绝“删掉别的表用外键引用的表、却没写 `rebuilds`”的迁移（I-261218-wmkg）。例子是 `20261128110225_direct_memory_generations`。
- 会增长的取值不用 `CHECK (列 IN (...))`，用参照表加触发器。
