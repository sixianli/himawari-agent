import json
import re
import unittest
from decimal import Decimal
from pathlib import Path

from credit import most_it_can_cost, refusal
from facts import compare, heard_clearly
from readings import readable
from sounds import misread

HERE = Path(__file__).resolve().parent


class Readings(unittest.TestCase):
    def test_reads_dates_times_people_and_prices_the_way_a_person_says_them(self):
        for written, spoken in {
            "4月1日14時": "しがつついたちじゅうよじ",
            "9月20日の9時半": "くがつはつかのくじはん",
            "１月８日 19:30": "いちがつようか じゅうくじさんじゅっぷん",
            "7月24日0時": "しちがつにじゅうよっかれいじ",
            "17日と19日": "じゅうしちにちとじゅうくにち",
            "2人で6,600円": "ふたりでろくせんろっぴゃくえん",
            "3名、13,800円": "さんめい、いちまんさんぜんはっぴゃくえん",
            "10分前": "じゅっぷん前",
        }.items():
            with self.subTest(written):
                self.assertEqual(readable(written), spoken)

    def test_reads_phone_numbers_one_digit_at_a_time(self):
        spoken = "ゼロごーゼロ、いちにーさんよん、ごーろくななはち"
        self.assertEqual(readable("050-1234-5678"), spoken)
        self.assertEqual(readable("050の1234の5678"), spoken)

    def test_leaves_lengths_of_time_and_words_alone(self):
        self.assertEqual(readable("2時間と3日間"), "に時間とさん日間")
        self.assertEqual(readable("ご本人に確認します。"), "ご本人に確認します。")

    def test_leaves_no_digit_for_the_voice_to_guess(self):
        for sentence in json.loads((HERE / "speaking.json").read_text())["sentences"]:
            self.assertIsNone(re.search(r"\d", readable(sentence["say"])), sentence["say"])


class Listening(unittest.TestCase):
    def test_the_same_facts_count_however_they_are_written(self):
        expected = ["1月16日", "19時30分", "2人", "12000円"]
        heard = "一月十六日の十九時半から二名様、お一つ1万2千円です"
        self.assertEqual(compare(expected, heard), {"missing": [], "invented": []})

    def test_a_wrong_time_is_both_missing_and_invented(self):
        self.assertEqual(
            compare(["19時"], "20時ですね"), {"missing": ["19時"], "invented": ["20時"]}
        )

    def test_two_ears_agree_when_the_numbers_do_whatever_the_words(self):
        self.assertTrue(heard_clearly(2, "19時に2名様ですね", "十九時に二人ですね。"))
        self.assertTrue(heard_clearly(2, "少々お待ちください", "少々お待ち下さい"))
        self.assertFalse(heard_clearly(2, "7時でお取りします", "11時でお取りします"))
        self.assertFalse(heard_clearly(2, "7時でお取りします", "お取りします"))

    def test_a_voice_without_words_or_with_far_too_many_was_not_heard(self):
        self.assertFalse(heard_clearly(3, "", "今日は"))
        self.assertTrue(heard_clearly(0.3, "", ""))
        self.assertFalse(heard_clearly(4, "ええ、" * 40, "今日は"))


class Speaking(unittest.TestCase):
    def test_long_vowels_are_the_same_however_the_ear_writes_them(self):
        self.assertEqual(misread([["ジューヨッカ"], ["ニメー"]], "ジュウヨッカニ、ニメイデ"), [])

    def test_a_wrong_reading_is_named(self):
        self.assertEqual(misread([["イチガツハツカ"]], "イチガツニジューニチ"), ["イチガツハツカ"])


class Credit(unittest.TestCase):
    def test_no_gpu_once_the_month_would_leave_the_free_credit(self):
        cap = Decimal(26)
        self.assertIsNone(refusal(Decimal(17), Decimal(1), Decimal(0), cap))
        self.assertIn("会超过 26", refusal(Decimal("25.5"), Decimal(1), Decimal(0), cap))
        self.assertIn("自付", refusal(Decimal(1), Decimal(1), Decimal("0.01"), cap))

    def test_counts_the_whole_machine_for_the_longest_it_may_run(self):
        rates = {
            "gpu_hour_cost_l4": "0.80",
            "gpu_hour_cost_a10g": "1.10",
            "cpu_hour_cost": "0.05",
            "mem_gib_hour_cost": "0.01",
        }
        prices = ["gpu_hour_cost_l4", "gpu_hour_cost_a10g"]
        self.assertEqual(most_it_can_cost(rates, prices, 1800), Decimal("0.68"))
        with self.assertRaisesRegex(SystemExit, "价目表里没有.*h100"):
            most_it_can_cost(rates, ["gpu_hour_cost_h100"], 1800)


if __name__ == "__main__":
    unittest.main()
