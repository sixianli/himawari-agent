#pragma once
#include <cstdint>

struct Preferences {
  void begin(const char*, bool) {}
  void end() {}
  uint32_t getUInt(const char* key, uint32_t otherwise);
  void putUInt(const char* key, uint32_t value);
};
