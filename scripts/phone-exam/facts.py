import re
import unicodedata

DIGITS = {
    "〇": 0,
    "零": 0,
    "一": 1,
    "二": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
}
SMALL = {"十": 10, "百": 100, "千": 1000}
KANJI = "〇零一二三四五六七八九十百千万"
NUMBER = re.compile(rf"[0-9{KANJI}]+")
FACT = re.compile(r"(\d+)(時\d+分|時間|時|月\d+日|月|日|人|円|分|泊|歳)")
FASTEST_LETTERS_PER_SECOND = 15
SHORTEST_WORD_SECONDS = 0.8
SPOKEN = (("ひとり", "1人"), ("ふたり", "2人"), ("お一人", "1人"))


def number(text: str) -> str:
    if text.isdigit():
        return str(int(text))
    if all(mark in DIGITS for mark in text):
        return str(int("".join(str(DIGITS[mark]) for mark in text)))
    total = part = 0
    current = None
    for token in re.findall(rf"\d+|[{KANJI}]", text):
        if token.isdigit():
            current = int(token)
        elif token in DIGITS:
            current = DIGITS[token] if current is None else current * 10 + DIGITS[token]
        elif token in SMALL:
            part += (1 if current is None else current) * SMALL[token]
            current = None
        else:
            total += (part + (current or 0) or 1) * 10_000
            part, current = 0, None
    return str(total + part + (current or 0))


def normal(text: str) -> str:
    plain = unicodedata.normalize("NFKC", text)
    plain = re.sub(r"<[^>]*>", "", plain)
    plain = re.sub(r"(?<=\d),(?=\d)", "", plain)
    plain = re.sub(rf"ニ(?=[{KANJI}])|(?<=[{KANJI}])ニ", "二", plain)
    plain = re.sub(r"[\s、。,.!?「」『』・ー〜~…]", "", plain)
    for word, written in SPOKEN:
        plain = plain.replace(word, written)
    plain = NUMBER.sub(lambda found: number(found.group()), plain)
    plain = re.sub(r"(\d+)(?:名様|人様|名)", r"\1人", plain)
    plain = re.sub(r"(\d+)時半", r"\1時30分", plain)
    return re.sub(r"(\d+)時間半", r"\1時間30分", plain)


def facts(text: str) -> list[str]:
    return ["".join(found) for found in FACT.findall(normal(text))]


def compare(expected: list[str], heard: str) -> dict[str, list[str]]:
    left = facts(heard)
    missing = []
    for fact in expected:
        if fact in left:
            left.remove(fact)
        else:
            missing.append(fact)
    known = set(expected)
    return {"missing": missing, "invented": [fact for fact in left if fact not in known]}


def heard_clearly(seconds: float, first: str, *others: str) -> bool:
    if not first.strip():
        return seconds < SHORTEST_WORD_SECONDS
    if len(first) > FASTEST_LETTERS_PER_SECOND * max(seconds, 1):
        return False
    return all(sorted(facts(first)) == sorted(facts(other)) for other in others)
