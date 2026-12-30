import re
p = "clients/apple/Sources/HimawariChat/DemoChat.swift"
s = open(p).read()
T = '我记着这些：\\n- 住在青空カレッジ北町校附近，学校对时间要求很严；计划 2031 年 6 月底搬家，之后长期留在当地做设计。\\n- 做事习惯很“工程师”：Git 按来源和验证边界拆 commit，从不 `git add -A`；主力电脑 8GB，家里还有 study-home，Docker 优先放服务器跑。青空ソフト\\n- 店里目标很明确：北京的 AI 应用/Agent 或 Java 后端岗，期望很高；12 月 15 日已拿到青空ソフト株式会社的通知，正准备材料。\\n- 中文母语，日语能力考试（144 分）已过，12 月刚考完，自评“一般”，读和写都行，カレッジ'
n = s.replace('("agent", mixedTrip),', '("agent", "' + T + '"),')
assert n != s
open(p, "w").write(n)
