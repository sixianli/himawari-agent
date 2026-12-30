const DOCUMENT_CONVERTERS = String.raw`def pdf_text(path):
    from pdfminer.high_level import extract_text
    return extract_text(path)

def pandoc_text(path):
    done = subprocess.run(["pandoc", "--wrap=none", "-t", "gfm", path], capture_output=True, timeout=600)
    if done.returncode != 0:
        raise RuntimeError(done.stderr.decode("utf-8", "replace").strip()[:200] or "pandoc")
    return done.stdout.decode("utf-8", "replace")

def cell(value):
    return "" if value is None else str(value).replace("\t", " ").replace("\n", " ")

def sheet_text(path):
    from openpyxl import load_workbook
    book = load_workbook(path, read_only=True, data_only=True)
    parts = []
    for sheet in book.worksheets:
        parts.append(f"## {sheet.title}")
        for row in sheet.iter_rows(values_only=True):
            line = "\t".join(cell(value) for value in row).rstrip("\t")
            if line:
                parts.append(line)
    return "\n".join(parts) + "\n"

def slides_text(path):
    from pptx import Presentation
    deck = Presentation(path)
    parts = []
    for number, slide in enumerate(deck.slides, 1):
        parts.append(f"## 第 {number} 页")
        for shape in slide.shapes:
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip():
                parts.append(shape.text_frame.text.strip())
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame.text.strip():
            parts.append("备注：" + slide.notes_slide.notes_text_frame.text.strip())
    return "\n".join(parts) + "\n"

CONVERTERS = {
    "pdf": ("pdf", pdf_text),
    "docx": ("word", pandoc_text),
    "odt": ("word", pandoc_text),
    "rtf": ("word", pandoc_text),
    "epub": ("ebook", pandoc_text),
    "html": ("html", pandoc_text),
    "htm": ("html", pandoc_text),
    "xlsx": ("excel", sheet_text),
    "xlsm": ("excel", sheet_text),
    "pptx": ("powerpoint", slides_text),
}
UNCONVERTIBLE = {"doc": "word", "xls": "excel", "ppt": "powerpoint"}
OFFICE = {"docx", "xlsx", "xlsm", "pptx"}

def needs_password(path, extension):
    if extension == "pdf":
        from pdfminer.pdfdocument import PDFDocument, PDFPasswordIncorrect
        from pdfminer.pdfparser import PDFParser
        with open(path, "rb") as handle:
            try:
                PDFDocument(PDFParser(handle))
            except PDFPasswordIncorrect:
                return True
        return False
    if extension in OFFICE:
        with open(path, "rb") as handle:
            return handle.read(8) == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
    if extension == "zip":
        import zipfile
        with zipfile.ZipFile(path) as archive:
            return any(entry.flag_bits & 1 for entry in archive.infolist())
    return False`;

export const COMPUTER_PLACE_FILE_SCRIPT = String.raw`import json, os, re, subprocess, sys, unicodedata

root, rel_dir, wanted, part_rel = sys.argv[1:5]
inline_tokens, head_tokens, outline_tokens = (int(value) for value in sys.argv[5:8])
reuse = sys.argv[8:] == ["reuse"]

def tokens(text):
    ascii_count = sum(1 for character in text if ord(character) < 128)
    return (ascii_count + 3) // 4 + (len(text) - ascii_count)

def same(path, data):
    if not reuse or os.path.islink(path) or not os.path.isfile(path):
        return False
    if os.path.getsize(path) != len(data):
        return False
    with open(path, "rb") as handle:
        return handle.read() == data

def unique(directory, name, data):
    stem, dot, extension = name.rpartition(".")
    if not dot or not stem:
        stem, extension = name, ""
    candidate, number = name, 2
    while os.path.lexists(os.path.join(directory, candidate)) and not same(os.path.join(directory, candidate), data):
        candidate = f"{stem} ({number}).{extension}" if extension else f"{stem} ({number})"
        number += 1
    return candidate

def decode(data):
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8"), "utf-8"
    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        return data.decode("utf-16"), "utf-16"
    if b"\x00" in data[:8192]:
        return None, None
    for encoding in ("utf-8", "gb18030", "shift_jis", "big5"):
        try:
            return data.decode(encoding), encoding
        except UnicodeDecodeError:
            continue
    return None, None

${DOCUMENT_CONVERTERS}
HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
FENCE = re.compile(r"^\s*(\x60\x60\x60|~~~)")

def outline(lines):
    found, fenced = [], False
    for number, line in enumerate(lines, 1):
        if FENCE.match(line):
            fenced = not fenced
            continue
        if fenced:
            continue
        match = HEADING.match(line)
        if match:
            found.append([number, match.group(1) + " " + match.group(2)])
    return found

def within(items, budget, size):
    kept, used = [], 0
    for item in items:
        cost = size(item)
        if used + cost > budget:
            break
        kept.append(item)
        used += cost
    return kept

directory = os.path.join(root, rel_dir)
os.makedirs(directory, exist_ok=True)
with open(os.path.join(root, part_rel), "rb") as handle:
    name = unique(directory, wanted, handle.read())
target = os.path.join(directory, name)
os.replace(os.path.join(root, part_rel), target)
result = {"path": os.path.join(rel_dir, name), "textPath": None, "kind": "text", "encoding": None}
extension = name.rpartition(".")[2].lower() if "." in name else ""
text = None
try:
    locked = needs_password(target, extension)
except Exception:
    locked = False
try:
    if locked:
        result["kind"] = CONVERTERS[extension][0] if extension in CONVERTERS else "binary"
        result["unreadable"] = "needs_password"
    elif extension in CONVERTERS:
        result["kind"], convert = CONVERTERS[extension]
        text = convert(target)
    elif extension in UNCONVERTIBLE:
        result["kind"] = UNCONVERTIBLE[extension]
        result["unreadable"] = "old_office_format"
    else:
        with open(target, "rb") as handle:
            text, result["encoding"] = decode(handle.read())
        if text is None:
            result["kind"] = "binary"
            result["unreadable"] = "binary"
except Exception as error:
    text = None
    result["unreadable"] = "convert_failed"
    result["detail"] = (type(error).__name__ + ": " + str(error))[:200]
if text is not None:
    text = unicodedata.normalize("NFC", text.replace("\r\n", "\n").replace("\r", "\n"))
    if result["kind"] != "text" or result["encoding"] != "utf-8":
        text_bytes = text.encode("utf-8", "replace")
        text_name = unique(directory, name + ".txt", text_bytes)
        with open(os.path.join(directory, text_name), "wb") as handle:
            handle.write(text_bytes)
        result["textPath"] = os.path.join(rel_dir, text_name)
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    headings = outline(lines)
    shown = within(headings, outline_tokens, lambda item: tokens(item[1]) + 3)
    result.update({
        "lines": len(lines),
        "characters": len(text),
        "tokens": tokens(text),
        "head": "\n".join(within(lines, head_tokens, lambda line: tokens(line) + 1)),
        "outline": shown,
        "omittedHeadings": len(headings) - len(shown),
    })
    if result["tokens"] <= inline_tokens:
        result["text"] = text
print(json.dumps(result, ensure_ascii=False))`;

export const COMPUTER_DOCUMENT_TEXT_SCRIPT = String.raw`import os, shutil, subprocess, sys

${DOCUMENT_CONVERTERS}

directory, name = sys.argv[1:3]
extension = name.rpartition(".")[2].lower()
status = 0
try:
    if extension in UNCONVERTIBLE:
        status = 3
    else:
        text = CONVERTERS[extension][1](os.path.join(directory, name))
        sys.stdout.buffer.write(text.encode("utf-8", "replace"))
        sys.stdout.buffer.flush()
except Exception as error:
    sys.stderr.write(type(error).__name__)
    status = 4
finally:
    shutil.rmtree(directory, ignore_errors=True)
sys.exit(status)`;

export const DOCUMENT_TEXT_OLD_FORMAT = 3;
