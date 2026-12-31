#include <cstdio>
#include <map>
#include <string>
#include <vector>

#include "../src/hand_logic.h"

static int failures = 0;

static void expect(bool holds, const std::string& what) {
  if (holds) return;
  failures++;
  printf("FAILED %s\n", what.c_str());
}

static bool refuses(const char* line) { return hand::read(line).act == hand::Act::refused; }

static void textTurnsIntoWhatThePhoneReads() {
  uint16_t units[8];
  expect(hand::toUtf16("Aé中😀", units, 8) == 5, "five units");
  expect(units[0] == 0x41 && units[1] == 0xE9 && units[2] == 0x4E2D && units[3] == 0xD83D && units[4] == 0xDE00, "units");
  for (const char* broken : {"\xE4\xB8", "\xC0\x80", "\xED\xA0\x80", "\xF8", "a\nb", "\x7F"}) expect(hand::toUtf16(broken, units, 8) == -1, "broken text");
  expect(hand::toUtf16("abc", units, 2) == -1, "text longer than the room");
}

static void aFingerIsWhereItWasAsked() {
  uint8_t report[hand::TOUCH_BYTES];
  hand::touchReport(report, true, 10000, 5000);
  expect(report[0] == 3 && report[2] == 0x10 && report[3] == 0x27 && report[4] == 0x88 && report[5] == 0x13 && report[12] == 1, "finger down");
  hand::touchReport(report, false, 1, 2);
  expect(report[0] == 2, "finger up");
}

static void onlyWholeOrdersAreDone() {
  const hand::Order tap = hand::read("7 tap 10000 0");
  expect(tap.id == 7 && tap.act == hand::Act::tap && tap.x == 10000 && tap.y == 0 && tap.ms == hand::TAP_MS, "tap");
  const hand::Order swipe = hand::read("8 swipe 9000 5000 1000 5000 300");
  expect(swipe.act == hand::Act::swipe && swipe.toX == 1000 && swipe.ms == 300, "swipe");
  const hand::Order typed = hand::read("9 type stop  去东京");
  expect(typed.act == hand::Act::type && std::string(typed.text) == "stop  去东京", "typed words are not orders");
  expect(hand::read("10 stop").act == hand::Act::stop, "stop");
  for (const char* wrong : {"tap 1 2", "1 tap", "1 tap 5", "1 tap 5 5 5", "1 tap 5 10001", "1 tap -1 5", "1 tap 5 5x", "1 tapping 5 5", "1 hold 5 5 3001",
                            "1 hold 5 5 49", "1 swipe 0 0 10001 0 300", "1 swipe 0 0 5 5 9999", "1 type", "1 type ", "1 type a\nb", "1 stop now",
                            "1 walk 601 0 8 25", "1 move 4001 0", "1 scroll 128", "-1 tap 5 5", "1 tap 99999999999 5", "", "1 "})
    expect(refuses(wrong), std::string("takes: ") + wrong);
}

static void anOrderIsDoneOnce() {
  hand::Numbered numbered;
  expect(numbered.isNew(1) && numbered.isNew(2) && !numbered.isNew(2) && !numbered.isNew(1) && numbered.isNew(3), "each number once");
  numbered.forget();
  expect(numbered.isNew(1), "a new connection counts again");
}

static void itLeavesThePhoneByItself() {
  hand::Attention app;
  expect(!hand::shouldRest(app, 60000) && hand::shouldRest(app, 60001), "nobody came");
  app.pairing = true;
  expect(!hand::shouldRest(app, 600000), "waits to be paired");
  app = {false, true, true, 5000, 0};
  expect(!hand::shouldRest(app, 65000) && hand::shouldRest(app, 65001), "came and said nothing");
  app.orderedAt = 60000;
  expect(!hand::shouldRest(app, 120000) && hand::shouldRest(app, 120001), "went quiet");
  app = {false, false, true, 70000, 60000};
  expect(!hand::shouldRest(app, 73000) && hand::shouldRest(app, 73001), "went away");
  app = {false, true, true, 0xFFFFFF00u, 0x10u};
  expect(!hand::shouldRest(app, 0x20u), "the clock wraps");
}

static std::map<int, std::map<char, int>> bitsByReport(int* depth) {
  std::map<int, std::map<char, int>> bits;
  int size = 0;
  int count = 0;
  int report = 0;
  std::vector<std::pair<int, int>> kept;
  for (size_t at = 0; at < sizeof(hand::REPORT_MAP);) {
    const uint8_t head = hand::REPORT_MAP[at++];
    const int bytes = (head & 3) == 3 ? 4 : head & 3;
    uint32_t value = 0;
    for (int i = 0; i < bytes; i++) value |= static_cast<uint32_t>(hand::REPORT_MAP[at++]) << (8 * i);
    switch (head & 0xFC) {
      case 0x74: size = static_cast<int>(value); break;
      case 0x94: count = static_cast<int>(value); break;
      case 0x84: report = static_cast<int>(value); break;
      case 0xA4: kept.push_back({size, count}); break;
      case 0xB4:
        size = kept.back().first;
        count = kept.back().second;
        kept.pop_back();
        break;
      case 0x80: bits[report]['i'] += size * count; break;
      case 0xB0: bits[report]['f'] += size * count; break;
      case 0xA0: (*depth)++; break;
      case 0xC0: (*depth)--; break;
      default: break;
    }
  }
  return bits;
}

static void thePhoneIsToldTheRealSizes() {
  int depth = 0;
  auto bits = bitsByReport(&depth);
  expect(depth == 0, "every collection is closed");
  const std::map<int, size_t> sizes = {{hand::MOUSE_REPORT_ID, hand::MOUSE_BYTES}, {hand::KEYBOARD_REPORT_ID, hand::KEYBOARD_BYTES},
                                       {hand::TOUCH_REPORT_ID, hand::TOUCH_BYTES}, {hand::TEXT_REPORT_ID, hand::TEXT_BYTES},
                                       {hand::BUTTON_REPORT_ID, hand::BUTTON_BYTES}};
  for (const auto& [report, bytes] : sizes)
    expect(bits[report]['i'] == static_cast<int>(bytes * 8), "report " + std::to_string(report) + " has " + std::to_string(bits[report]['i']) + " bits");
  expect(bits[hand::TOUCH_LIMIT_REPORT_ID]['f'] == 8, "how many fingers");
}

int main() {
  textTurnsIntoWhatThePhoneReads();
  aFingerIsWhereItWasAsked();
  onlyWholeOrdersAreDone();
  anOrderIsDoneOnce();
  itLeavesThePhoneByItself();
  thePhoneIsToldTheRealSizes();
  if (failures == 0) printf("PHONE_HAND_OK\n");
  return failures == 0 ? 0 : 1;
}
