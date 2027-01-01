#pragma once

#define ESP_RST_POWERON 1
#define ESP_RST_SW 3
int esp_reset_reason();
void esp_restart();
