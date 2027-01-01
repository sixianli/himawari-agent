#pragma once
#include <cstdint>

#define ESP_MAC_BT 2
void esp_read_mac(uint8_t* address, int kind);
