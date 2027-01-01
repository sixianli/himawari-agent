#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "port.h"

#define RTC_NOINIT_ATTR __attribute__((section("kept_over_restart")))

uint32_t millis();
void delay(uint32_t ms);

struct Wire {
  void begin(int) {}
  void setTxTimeoutMs(int) {}
  int available();
  int read();
  void printf(const char* shape, ...) __attribute__((format(printf, 2, 3)));
  void println(const char* line);
};
extern Wire Serial;
