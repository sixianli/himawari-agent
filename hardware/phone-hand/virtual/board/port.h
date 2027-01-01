#pragma once

#include <assert.h>
#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#define H_SYSCFG_
#define MYNEWT_VAL_BLE_TRANSPORT_EVT_SIZE 257
#include "nimble/esp_port/port/include/esp_nimble_cfg.h"

#define _QUEUE_H_
#include <sys/queue.h>
#ifndef SLIST_REMOVE_AFTER
#define SLIST_REMOVE_AFTER(item, field) ((item)->field.sle_next = (item)->field.sle_next->field.sle_next)
#endif
#ifndef STAILQ_REMOVE_AFTER
#define STAILQ_REMOVE_AFTER(head, item, field)                                                          \
  do {                                                                                                  \
    if (((item)->field.stqe_next = (item)->field.stqe_next->field.stqe_next) == NULL)                   \
      (head)->stqh_last = &(item)->field.stqe_next;                                                     \
  } while (0)
#endif
#ifndef STAILQ_LAST
#define STAILQ_LAST(head, type, field) \
  (STAILQ_EMPTY(head) ? NULL : (struct type*)((char*)(head)->stqh_last - offsetof(struct type, field)))
#endif

#define _NIMBLE_NPL_OS_H_
#define BLE_NPL_OS_ALIGNMENT 8
#define BLE_NPL_TIME_FOREVER UINT32_MAX
typedef uint32_t ble_npl_time_t;
typedef int32_t ble_npl_stime_t;
struct ble_npl_event {
  void (*act)(struct ble_npl_event*);
  void* arg;
  bool queued;
};
struct ble_npl_eventq {
  void* q;
};
struct ble_npl_callout {
  struct ble_npl_event event;
  struct ble_npl_eventq* queue;
  ble_npl_time_t due;
  bool active;
};
struct ble_npl_mutex {
  void* kept;
};
struct ble_npl_sem {
  void* kept;
};

typedef void (*TaskFunction_t)(void*);
typedef void* TaskHandle_t;
typedef void* QueueHandle_t;
typedef int BaseType_t;
typedef unsigned UBaseType_t;
typedef uint32_t TickType_t;
#define pdTRUE 1
#define pdFALSE 0
#define portMAX_DELAY UINT32_MAX
#define pdMS_TO_TICKS(ms) (ms)

#ifdef __cplusplus
extern "C" {
#endif
void ble_npl_callout_deinit(struct ble_npl_callout* one);
QueueHandle_t xQueueCreate(unsigned room, unsigned size);
BaseType_t xQueueSend(QueueHandle_t queue, const void* item, TickType_t wait);
BaseType_t xQueueReceive(QueueHandle_t queue, void* item, TickType_t wait);
BaseType_t xQueueReset(QueueHandle_t queue);
TaskHandle_t xTaskGetCurrentTaskHandle(void);
BaseType_t xTaskNotifyGive(TaskHandle_t task);
uint32_t ulTaskNotifyTake(BaseType_t clear, TickType_t wait);
uint32_t ulTaskNotifyValueClear(TaskHandle_t task, uint32_t bits);
#ifdef __cplusplus
}
#endif
