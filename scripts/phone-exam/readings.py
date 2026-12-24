import re
import unicodedata

ONES = ["", "いち", "に", "さん", "よん", "ご", "ろく", "なな", "はち", "きゅう"]
HUNDREDS = {1: "ひゃく", 3: "さんびゃく", 6: "ろっぴゃく", 8: "はっぴゃく"}
THOUSANDS = {1: "せん", 3: "さんぜん", 8: "はっせん"}
SPELLED = ["ゼロ", "いち", "にー", "さん", "よん", "ごー", "ろく", "なな", "はち", "きゅう"]
MONTHS = {4: "しがつ", 7: "しちがつ", 9: "くがつ"}
DAYS = {
    1: "ついたち",
    2: "ふつか",
    3: "みっか",
    4: "よっか",
    5: "いつか",
    6: "むいか",
    7: "なのか",
    8: "ようか",
    9: "ここのか",
    10: "とおか",
    14: "じゅうよっか",
    20: "はつか",
    24: "にじゅうよっか",
}
PEOPLE = {1: "ひとり", 2: "ふたり", 4: "よにん"}
PHONE = re.compile(r"(?<!\d)(0\d{1,4})[-の](\d{1,4})[-の](\d{3,4})(?!\d)|(?<!\d)(0\d{9,10})(?!\d)")


def number(value: int) -> str:
    if value == 0:
        return "ゼロ"
    if value >= 10_000:
        rest = value % 10_000
        return number(value // 10_000) + "まん" + (number(rest) if rest else "")
    thousands, hundreds = value // 1000, value // 100 % 10
    tens, ones = value // 10 % 10, value % 10
    said = THOUSANDS.get(thousands, ONES[thousands] + "せん") if thousands else ""
    said += HUNDREDS.get(hundreds, ONES[hundreds] + "ひゃく") if hundreds else ""
    said += ("" if tens == 1 else ONES[tens]) + "じゅう" if tens else ""
    return said + ONES[ones]


def day(value: int) -> str:
    if value in DAYS:
        return DAYS[value]
    last = {7: "しち", 9: "く"}.get(value % 10, ONES[value % 10])
    return number(value - value % 10) * (value >= 10) + last + "にち"


def hour(value: int) -> str:
    last = {4: "よ", 9: "く"}.get(value % 10, ONES[value % 10])
    if value == 0:
        return "れいじ"
    return number(value - value % 10) * (value >= 10) + last + "じ"


def minute(value: int) -> str:
    ending = {1: "いっぷん", 3: "さんぷん", 4: "よんぷん", 6: "ろっぷん", 8: "はっぷん"}
    tens = number(value - value % 10) * (value >= 10)
    if value % 10 == 0:
        return "れいふん" if value == 0 else tens[:-1] + "っぷん"
    return tens + ending.get(value % 10, ONES[value % 10] + "ふん")


def phone(found: re.Match) -> str:
    groups = [group for group in found.groups() if group]
    return "、".join("".join(SPELLED[int(digit)] for digit in group) for group in groups)


def said(pattern: str, reading):
    return re.compile(pattern), lambda found: reading(int(found.group(1)))


RULES = [
    (
        re.compile(r"(?<!\d)([01]?\d|2[0-4]):([0-5]\d)(?!\d)"),
        lambda found: (
            hour(int(found.group(1))) + minute(int(found.group(2))) * (found.group(2) != "00")
        ),
    ),
    said(
        r"(?<!\d)(1[0-2]|[1-9])月(?=\d|$|[^\d])",
        lambda value: MONTHS.get(value, number(value) + "がつ"),
    ),
    said(r"(?<!\d)(3[01]|[12]\d|[1-9])日(?!間)", day),
    said(r"(?<!\d)(2[0-4]|1?\d)時(?!間)", hour),
    said(r"(?<!\d)([1-5]?\d)分", minute),
    said(r"(?<!\d)(\d+)人(?!前)", lambda value: PEOPLE.get(value, number(value) + "にん")),
    said(r"(?<!\d)(\d+)名", lambda value: number(value) + "めい"),
    said(r"(\d+)円", lambda value: number(value) + "えん"),
    said(r"(\d+)", number),
]


def readable(text: str) -> str:
    plain = unicodedata.normalize("NFKC", text)
    plain = re.sub(r"(?<=\d),(?=\d{3})", "", plain)
    plain = PHONE.sub(phone, plain)
    for pattern, reading in RULES:
        plain = pattern.sub(reading, plain)
    return plain.replace("じ半", "じはん")
