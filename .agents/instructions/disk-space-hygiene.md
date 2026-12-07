<a id="disk-space-hygiene"></a>
# 磁盘空间整洁

- 完整构建、完整测试或上线之前用 `df -h` 看空闲空间，不够就报告。
- 清理由脚本做，不手工删：生产机上 `deploy.sh` 调 `release-cleanup.py`，开发机上 `scripts/disk-hygiene/prune-rebuildable.py` 和 `prune-local.py`（不带 `--apply` 先看会删什么）。一种新的可重建产物开始堆积时，把它的匹配模式加进脚本和测试。
- 只删本任务或之前测试运行创建的可重建产物；测试报告、日志、截图、被引为证据的东西、备份和恢复点都保留，减少证据之前先问。删 Andy Mac 上的文件只认他在 Mac 线程亲手打的字。
- 任务结束时报告删了哪些路径、释放了多少空间、哪些大文件有意保留及原因。
