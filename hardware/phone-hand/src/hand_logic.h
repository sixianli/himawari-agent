#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "hand_reports.h"

namespace hand {

static constexpr const char* PROGRAM = "finger-1";
static constexpr int FULL_SCALE = 10000;
static constexpr int TAP_MS = 50;
static constexpr int SHORTEST_PRESS_MS = 50;
static constexpr int LONGEST_PRESS_MS = 3000;
static constexpr size_t LONGEST_ORDER = 180;
static constexpr uint32_t NEVER_CAME_MS = 60000;
static constexpr uint32_t WENT_QUIET_MS = 60000;
static constexpr uint32_t WENT_AWAY_MS = 3000;

inline bool onScreen(int x, int y) { return x >= 0 && y >= 0 && x <= FULL_SCALE && y <= FULL_SCALE; }

inline void touchReport(uint8_t* report, bool down, int x, int y) {
  memset(report, 0, TOUCH_BYTES);
  report[0] = down ? 0x03 : 0x02;
  report[1] = 1;
  report[2] = static_cast<uint8_t>(x & 0xFF);
  report[3] = static_cast<uint8_t>(x >> 8);
  report[4] = static_cast<uint8_t>(y & 0xFF);
  report[5] = static_cast<uint8_t>(y >> 8);
  report[TOUCH_BYTES - 1] = 1;
}

inline int toUtf16(const char* text, uint16_t* units, int room) {
  const uint8_t* at = reinterpret_cast<const uint8_t*>(text);
  int count = 0;
  while (*at != 0) {
    uint32_t point = 0;
    int more = 0;
    uint32_t least = 0;
    if (*at < 0x80) {
      point = *at;
    } else if ((*at & 0xE0) == 0xC0) {
      point = *at & 0x1F;
      more = 1;
      least = 0x80;
    } else if ((*at & 0xF0) == 0xE0) {
      point = *at & 0x0F;
      more = 2;
      least = 0x800;
    } else if ((*at & 0xF8) == 0xF0) {
      point = *at & 0x07;
      more = 3;
      least = 0x10000;
    } else {
      return -1;
    }
    at++;
    for (int i = 0; i < more; i++, at++) {
      if ((*at & 0xC0) != 0x80) return -1;
      point = (point << 6) | (*at & 0x3F);
    }
    if (point < least || point > 0x10FFFF || (point >= 0xD800 && point <= 0xDFFF)) return -1;
    if (point < 0x20 || point == 0x7F) return -1;
    if (count + (point > 0xFFFF ? 2 : 1) > room) return -1;
    if (point > 0xFFFF) {
      point -= 0x10000;
      units[count++] = static_cast<uint16_t>(0xD800 | (point >> 10));
      units[count++] = static_cast<uint16_t>(0xDC00 | (point & 0x3FF));
    } else {
      units[count++] = static_cast<uint16_t>(point);
    }
  }
  return count;
}

enum class Act { refused, ping, stop, rest, wake, tap, hold, swipe, type, enter, home, walk, move, scroll, down, up, click };

struct Order {
  int id = 0;
  Act act = Act::refused;
  int x = 0;
  int y = 0;
  int toX = 0;
  int toY = 0;
  int ms = 0;
  const char* text = nullptr;
};

inline bool pressLasts(int ms) { return ms >= SHORTEST_PRESS_MS && ms <= LONGEST_PRESS_MS; }

inline bool numbers(const char* text, int* values, int count) {
  for (int i = 0; i < count; i++) {
    if (*text++ != ' ') return false;
    char* end = nullptr;
    const long value = strtol(text, &end, 10);
    if (end == text || *text == ' ' || value < -100000 || value > 100000) return false;
    values[i] = static_cast<int>(value);
    text = end;
  }
  return *text == 0;
}

inline bool begins(const char* text, const char* word, const char** rest) {
  const size_t length = strlen(word);
  if (strncmp(text, word, length) != 0 || (text[length] != ' ' && text[length] != 0)) return false;
  *rest = text + length;
  return true;
}

inline Order read(const char* line) {
  Order order;
  int offset = 0;
  if (sscanf(line, "%d %n", &order.id, &offset) != 1 || offset == 0 || order.id < 0) return order;
  const char* asked = line + offset;
  const char* rest = nullptr;
  int at[5] = {};
  if (begins(asked, "tap", &rest)) {
    if (!numbers(rest, at, 2) || !onScreen(at[0], at[1])) return order;
    order.act = Act::tap;
    order.x = at[0];
    order.y = at[1];
    order.ms = TAP_MS;
  } else if (begins(asked, "hold", &rest)) {
    if (!numbers(rest, at, 3) || !onScreen(at[0], at[1]) || !pressLasts(at[2])) return order;
    order.act = Act::hold;
    order.x = at[0];
    order.y = at[1];
    order.ms = at[2];
  } else if (begins(asked, "swipe", &rest)) {
    if (!numbers(rest, at, 5) || !onScreen(at[0], at[1]) || !onScreen(at[2], at[3]) || !pressLasts(at[4])) return order;
    order.act = Act::swipe;
    order.x = at[0];
    order.y = at[1];
    order.toX = at[2];
    order.toY = at[3];
    order.ms = at[4];
  } else if (begins(asked, "walk", &rest)) {
    if (!numbers(rest, at, 4) || abs(at[0]) > 600 || abs(at[1]) > 600) return order;
    if (at[2] < 1 || at[2] > 40 || at[3] < 8 || at[3] > 60) return order;
    order.act = Act::walk;
    order.x = at[0];
    order.y = at[1];
    order.toX = at[2];
    order.ms = at[3];
  } else if (begins(asked, "move", &rest)) {
    if (!numbers(rest, at, 2) || abs(at[0]) > 4000 || abs(at[1]) > 4000) return order;
    order.act = Act::move;
    order.x = at[0];
    order.y = at[1];
  } else if (begins(asked, "scroll", &rest)) {
    if (!numbers(rest, at, 1) || abs(at[0]) > 127) return order;
    order.act = Act::scroll;
    order.y = at[0];
  } else if (strncmp(asked, "type ", 5) == 0) {
    uint16_t units[LONGEST_ORDER];
    if (toUtf16(asked + 5, units, LONGEST_ORDER) <= 0) return order;
    order.act = Act::type;
    order.text = asked + 5;
  } else {
    static constexpr struct {
      const char* word;
      Act act;
    } BARE[] = {{"ping", Act::ping}, {"stop", Act::stop},   {"rest", Act::rest}, {"wake", Act::wake}, {"enter", Act::enter},
                {"home", Act::home}, {"down", Act::down}, {"up", Act::up},     {"click", Act::click}};
    for (const auto& bare : BARE) {
      if (strcmp(asked, bare.word) == 0) order.act = bare.act;
    }
  }
  return order;
}

struct Attention {
  bool pairing = false;
  bool listening = false;
  bool everCame = false;
  uint32_t changedAt = 0;
  uint32_t orderedAt = 0;
};

inline bool shouldRest(const Attention& app, uint32_t now) {
  if (app.listening) {
    const uint32_t last = static_cast<int32_t>(app.orderedAt - app.changedAt) > 0 ? app.orderedAt : app.changedAt;
    return now - last > WENT_QUIET_MS;
  }
  if (app.everCame) return now - app.changedAt > WENT_AWAY_MS;
  return !app.pairing && now > NEVER_CAME_MS;
}

struct Numbered {
  int last = -1;
  bool isNew(int id) {
    if (id <= last) return false;
    last = id;
    return true;
  }
  void forget() { last = -1; }
};

}
