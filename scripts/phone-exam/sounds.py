import re

VOWEL = {
    "オ": "オコソトノホモヨロゴゾドボポョォヲ",
    "エ": "エケセテネヘメレゲゼデベペェ",
    "ウ": "ウクスツヌフムユルグズヅブプュゥ",
}
SAME = str.maketrans({"ヲ": "オ", "ヂ": "ジ", "ヅ": "ズ"})


def spoken(kana: str) -> str:
    plain = re.sub(r"[^ァ-ヺー]", "", kana).translate(SAME)
    plain = re.sub(rf"(?<=[{VOWEL['オ']}])[ウオ]", "ー", plain)
    plain = re.sub(rf"(?<=[{VOWEL['エ']}])[イエ]", "ー", plain)
    return re.sub(rf"(?<=[{VOWEL['ウ']}])ウ", "ー", plain)


def misread(must_sound: list[list[str]], heard: str) -> list[str]:
    said = spoken(heard)
    return [
        choices[0]
        for choices in must_sound
        if not any(spoken(choice) in said for choice in choices)
    ]
