import html
import re
import shutil
import sys
from datetime import date, datetime, timezone
from email.utils import format_datetime
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote

PER_PAGE = 5
FEED_ITEMS = 10


class Stop(Exception):
    pass


def read_post(path):
    lines = path.read_text(encoding="utf-8").split("\n")
    if lines[0].strip() != "---" or "---" not in [line.strip() for line in lines[1:]]:
        raise Stop(f"{path.name} 开头没有写全")
    end = next(at for at, line in enumerate(lines[1:], 1) if line.strip() == "---")
    head = dict((part.strip() for part in line.split(":", 1)) for line in lines[1:end] if ":" in line)
    if not head.get("title"):
        raise Stop(f"{path.name} 缺 title")
    try:
        written = date.fromisoformat(head.get("date", ""))
    except ValueError:
        raise Stop(f"{path.name} 日期不对") from None
    tags = list(dict.fromkeys(tag.strip() for tag in head.get("tags", "").split(",") if tag.strip()))
    return {
        "name": path.stem,
        "title": head["title"],
        "date": written,
        "tags": tags,
        "draft": head.get("draft") == "true",
        "body": "\n".join(lines[end + 1 :]),
    }


def link(href, words):
    return f'<a href="{html.escape(href)}">{html.escape(words)}</a>'


def inline(text, titles):
    kept = []

    def keep(markup):
        kept.append(markup)
        return f"\0{len(kept) - 1}\0"

    def wiki(match):
        name = match.group(1)
        return keep(link(f"{name}.html", titles[name]) if name in titles else html.escape(name))

    def outside(match):
        return keep(f'<a href="{html.escape(match.group(2))}">') + match.group(1) + keep("</a>")

    text = re.sub(r"`([^`]+)`", lambda match: keep(f"<code>{html.escape(match.group(1))}</code>"), text)
    text = re.sub(r"\[\[([^\[\]]+)\]\]", wiki, text)
    text = re.sub(r"\[([^\[\]]+)\]\(([^()\s]+)\)", outside, text)
    text = html.escape(text, quote=False)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\*(.+?)\*", r"<em>\1</em>", text)
    return re.sub("\0(\\d+)\0", lambda match: kept[int(match.group(1))], text)


def cells(line, kind, titles):
    parts = [part.strip() for part in line.strip().strip("|").split("|")]
    return "<tr>" + "".join(f"<{kind}>{inline(part, titles)}</{kind}>" for part in parts) + "</tr>"


def body_html(text, titles):
    lines = text.split("\n")
    out = []
    at = 0
    starts = re.compile(r"#{1,6} |```|- |\d+\. |\|")
    while at < len(lines):
        line = lines[at]
        if not line.strip():
            at += 1
        elif line.startswith("```"):
            end = next((n for n in range(at + 1, len(lines)) if lines[n].startswith("```")), len(lines))
            out.append(f"<pre><code>{html.escape(chr(10).join(lines[at + 1 : end]), quote=False)}</code></pre>")
            at = end + 1
        elif heading := re.match(r"(#{1,6}) (.*)", line):
            size = len(heading.group(1))
            out.append(f"<h{size}>{inline(heading.group(2).strip(), titles)}</h{size}>")
            at += 1
        elif item := re.match(r"- |\d+\. ", line):
            pattern, kind = (r"- (.*)", "ul") if item.group() == "- " else (r"\d+\. (.*)", "ol")
            out.append(f"<{kind}>")
            while at < len(lines) and (found := re.match(pattern, lines[at])):
                out.append(f"<li>{inline(found.group(1), titles)}</li>")
                at += 1
            out.append(f"</{kind}>")
        elif line.startswith("|") and at + 1 < len(lines) and re.fullmatch(r"\|[\s:|-]+\|", lines[at + 1].strip()):
            out.append(f"<table><thead>{cells(line, 'th', titles)}</thead><tbody>")
            at += 2
            while at < len(lines) and lines[at].startswith("|"):
                out.append(cells(lines[at], "td", titles))
                at += 1
            out.append("</tbody></table>")
        else:
            words = [line.strip()]
            at += 1
            while at < len(lines) and lines[at].strip() and not starts.match(lines[at]):
                words.append(lines[at].strip())
                at += 1
            out.append(f"<p>{inline(' '.join(words), titles)}</p>")
    return "\n".join(out)


def page(title, body):
    return (
        '<!doctype html>\n<html lang="zh">\n<head><meta charset="utf-8">'
        f"<title>{html.escape(title)}</title></head>\n<body>\n{body}\n</body>\n</html>\n"
    )


def listing(links):
    return "<main>\n" + "\n".join(f"<p>{one}</p>" for one in links) + "\n</main>"


def site_files(posts, base):
    titles = {post["name"]: post["title"] for post in posts}
    files = {}
    tags = {}
    for post in posts:
        for tag in post["tags"]:
            tags.setdefault(tag, []).append(post)
        foot = "".join(link(f"../tags/{tag}.html", tag) for tag in post["tags"])
        files[f"posts/{post['name']}.html"] = page(
            post["title"],
            f"<h1>{html.escape(post['title'])}</h1>\n<article>\n{body_html(post['body'], titles)}\n</article>\n"
            f"<footer>{foot}</footer>",
        )
    to_posts = lambda chosen, up: [link(f"{up}posts/{post['name']}.html", post["title"]) for post in chosen]
    for tag, tagged in tags.items():
        files[f"tags/{tag}.html"] = page(tag, listing(to_posts(tagged, "../")))
    if tags:
        order = sorted(tags, key=lambda tag: (-len(tags[tag]), tag))
        files["tags/index.html"] = page("标签", listing(link(f"{tag}.html", f"{tag}（{len(tags[tag])}）") for tag in order))
    pages = max(1, -(-len(posts) // PER_PAGE))
    for number in range(1, pages + 1):
        first = number == 1
        links = to_posts(posts[(number - 1) * PER_PAGE : number * PER_PAGE], "" if first else "../")
        if not first:
            links.append(link("../index.html" if number == 2 else f"{number - 1}.html", "上一页"))
        if number < pages:
            links.append(link(f"{'page/' if first else ''}{number + 1}.html", "下一页"))
        files["index.html" if first else f"page/{number}.html"] = page("首页", listing(links))
    if base:
        files.update(feeds(posts, base))
    return files


def feeds(posts, base):
    root = html.escape(base.rstrip("/") + "/")
    address = lambda post: f"{root}posts/{quote(post['name'])}.html"
    items = "".join(
        f"<item><title>{html.escape(post['title'])}</title><link>{address(post)}</link><guid>{address(post)}</guid>"
        f"<pubDate>{format_datetime(datetime(post['date'].year, post['date'].month, post['date'].day, tzinfo=timezone.utc))}</pubDate></item>"
        for post in posts[:FEED_ITEMS]
    )
    urls = "".join(f"<url><loc>{address(post)}</loc><lastmod>{post['date']}</lastmod></url>" for post in posts)
    head = '<?xml version="1.0" encoding="utf-8"?>\n'
    return {
        "feed.xml": f'{head}<rss version="2.0"><channel><title>博客</title><link>{root}</link><description>博客</description>{items}</channel></rss>\n',
        "sitemap.xml": f'{head}<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>{root}</loc></url>{urls}</urlset>\n',
    }


def build(argv):
    drafts = "--drafts" in argv
    argv = [word for word in argv if word != "--drafts"]
    base = None
    if "--base" in argv:
        at = argv.index("--base")
        base = argv[at + 1] if at + 1 < len(argv) else ""
        if not re.match(r"https?://[^/]+", base):
            raise Stop("--base 要写 http 或 https 网址")
        del argv[at : at + 2]
    if len(argv) != 2:
        raise Stop("要写源文件夹和输出文件夹")
    source, target = map(Path, argv)
    if not source.is_dir():
        raise Stop(f"没有源文件夹 {source}")
    everything = {}
    for path in sorted(source.rglob("*.md")):
        if path.stem in everything:
            raise Stop(f"{path.name} 短名重复")
        everything[path.stem] = read_post(path)
    posts = [post for post in everything.values() if drafts or not post["draft"]]
    posts.sort(key=lambda post: post["name"])
    posts.sort(key=lambda post: post["date"], reverse=True)
    files = site_files(posts, base)
    if target.exists():
        shutil.rmtree(target)
    for name, text in files.items():
        (target / name).parent.mkdir(parents=True, exist_ok=True)
        (target / name).write_text(text, encoding="utf-8")
    print(f"生成 {len(posts)} 篇，跳过草稿 {len(everything) - len(posts)} 篇")


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.found = set()

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.found.update(value for name, value in attrs if name == "href" and value)


def check(argv):
    if len(argv) != 1 or not Path(argv[0]).is_dir():
        raise Stop("没有这个文件夹")
    root = Path(argv[0])
    broken = []
    for path in root.rglob("*.html"):
        reader = Links()
        reader.feed(path.read_text(encoding="utf-8"))
        for href in reader.found:
            target = unquote(re.split(r"[?#]", href)[0])
            if target and not re.match(r"[A-Za-z][A-Za-z0-9+.-]*:|//", href) and not (path.parent / target).exists():
                broken.append((path.relative_to(root).as_posix(), href))
    for name, href in sorted(broken):
        print(f"{name} -> {href}")
    if not broken:
        print("没有坏链接")
    return 1 if broken else 0


def main():
    commands = {"build": build, "check": check}
    try:
        if len(sys.argv) < 2 or sys.argv[1] not in commands:
            raise Stop("命令是 build 或 check")
        return commands[sys.argv[1]](sys.argv[2:]) or 0
    except (Stop, OSError, UnicodeError) as problem:
        print(f"错误：{problem}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
