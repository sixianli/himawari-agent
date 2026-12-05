#!/bin/sh
set -eu
skill="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cd "$work"

printf '# 周报\n\n- 本周完成：技能机制\n- 下周：文档工具\n\n| 项目 | 金额 |\n| --- | --- |\n| 服务器 | 12 |\n' > 内容.md
pandoc 内容.md -o 周报.docx --reference-doc="$skill/reference.docx"
python3 -I -c 'import sys, docx; text = "\n".join(p.text for p in docx.Document(sys.argv[1]).paragraphs); assert "本周完成" in text, text' 周报.docx

printf '<h1>周报</h1><div class="meta">2026-12-04</div><p>本周完成技能机制。<span lang="ja">日本語も確認</span></p><table><tr><th>项目</th><th class="num">金额</th></tr><tr><td>服务器</td><td class="num">12</td></tr></table>' > 内容.html
/usr/lib/himawari-document-python/bin/python "$skill/make_pdf.py" 内容.html 周报.pdf

python3 -I -c 'import openpyxl, pypdf, pdfminer; from openpyxl import Workbook; book = Workbook(); book.active.append(["日期", "金额"]); book.save("表.xlsx")'
fc-list :lang=zh family | grep -q "Noto Sans CJK"
fc-list :lang=zh family | grep -q "LXGW WenKai"
echo "SKILL_SELFTEST_OK documents"
