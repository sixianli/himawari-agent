#include <NimBLEDevice.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <deque>
#include <fstream>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "Arduino.h"
#include "Preferences.h"
#include "esp_mac.h"
#include "esp_system.h"

extern "C" {
#include "nimble/nimble/host/store/config/src/ble_store_config_priv.h"
#include "nimble/nimble/include/nimble/nimble_npl.h"
#include "nimble/nimble/transport/include/nimble/transport.h"
#include "nimble/nimble/transport/include/nimble/transport_impl.h"
#include "nimble/porting/nimble/include/os/os_mbuf.h"
}

using Clock = std::chrono::steady_clock;
using std::chrono::milliseconds;

static constexpr int RESTARTED = 3;
static constexpr int RADIO_GONE = 4;
static const Clock::time_point began = Clock::now();

uint32_t millis() { return std::chrono::duration_cast<milliseconds>(Clock::now() - began).count(); }
void delay(uint32_t ms) { std::this_thread::sleep_for(milliseconds(ms)); }

template <typename Ready>
static bool waitFor(std::condition_variable& bell, std::unique_lock<std::mutex>& held, uint32_t ms, Ready ready) {
  if (ms != UINT32_MAX) return bell.wait_for(held, milliseconds(ms), ready);
  bell.wait(held, ready);
  return true;
}

Wire Serial;

int Wire::available() {
  pollfd input{0, POLLIN, 0};
  return poll(&input, 1, 0) > 0 && (input.revents & POLLIN);
}

int Wire::read() {
  char letter;
  if (::read(0, &letter, 1) != 1) _exit(0);
  return letter;
}

void Wire::printf(const char* shape, ...) {
  va_list values;
  va_start(values, shape);
  vprintf(shape, values);
  va_end(values);
  fflush(stdout);
}

void Wire::println(const char* line) { printf("%s\n", line); }

extern char __start_kept_over_restart[];
extern char __stop_kept_over_restart[];

static std::string memory(const char* name) { return std::string(getenv("BOARD_MEMORY")) + "/" + name; }

static void keep(const char* name, const void* from, size_t size) {
  std::ofstream(memory(name), std::ios::binary).write(static_cast<const char*>(from), size);
}

static size_t recall(const char* name, void* into, size_t room) {
  std::ifstream file(memory(name), std::ios::binary);
  file.read(static_cast<char*>(into), room);
  return file.gcount();
}

static size_t keptOverRestart() { return __stop_kept_over_restart - __start_kept_over_restart; }

uint32_t Preferences::getUInt(const char* key, uint32_t otherwise) {
  uint32_t value;
  return recall(key, &value, sizeof(value)) == sizeof(value) ? value : otherwise;
}

void Preferences::putUInt(const char* key, uint32_t value) { keep(key, &value, sizeof(value)); }

void esp_read_mac(uint8_t* address, int) {
  const uint8_t made[6] = {0x02, 0x11, 0x22, 0x33, 0x44, 0x55};
  memcpy(address, made, sizeof(made));
}

int esp_reset_reason() { return access(memory("restart").c_str(), F_OK) == 0 ? ESP_RST_SW : ESP_RST_POWERON; }

void esp_restart() {
  keep("restart", __start_kept_over_restart, keptOverRestart());
  Serial.println("restart");
  _exit(RESTARTED);
}

struct Queue {
  unsigned room;
  unsigned size;
  std::mutex lock;
  std::condition_variable bell;
  std::deque<std::vector<char>> items;
};

struct Task {
  std::mutex lock;
  std::condition_variable bell;
  uint32_t value = 0;
};

struct Events {
  std::mutex lock;
  std::condition_variable bell;
  std::deque<ble_npl_event*> waiting;
};

struct Count {
  std::mutex lock;
  std::condition_variable bell;
  unsigned left;
};

static std::mutex alarmLock;
static std::condition_variable alarmBell;
static std::vector<ble_npl_callout*> alarms;

static Events& events(ble_npl_eventq* queue) { return *static_cast<Events*>(queue->q); }
static std::recursive_timed_mutex& mutex(ble_npl_mutex* one) { return *static_cast<std::recursive_timed_mutex*>(one->kept); }
static Count& count(ble_npl_sem* one) { return *static_cast<Count*>(one->kept); }

static void ringAlarms() {
  std::unique_lock held(alarmLock);
  for (;;) {
    uint32_t next = 1000;
    for (ble_npl_callout* one : alarms) {
      if (!one->active) continue;
      const int32_t left = static_cast<int32_t>(one->due - millis());
      if (left > 0) {
        next = std::min<uint32_t>(next, left);
        continue;
      }
      one->active = false;
      ble_npl_eventq_put(one->queue, &one->event);
    }
    alarmBell.wait_for(held, milliseconds(next));
  }
}

static int radio = -1;
static std::mutex radioLock;

static void hear(void* into, size_t size) {
  for (uint8_t* at = static_cast<uint8_t*>(into); size > 0;) {
    const ssize_t got = ::read(radio, at, size);
    if (got <= 0) _exit(RADIO_GONE);
    at += got;
    size -= got;
  }
}

static void say(uint8_t kind, std::vector<uint8_t> body) {
  body.insert(body.begin(), kind);
  std::lock_guard held(radioLock);
  if (::send(radio, body.data(), body.size(), MSG_NOSIGNAL) != static_cast<ssize_t>(body.size())) _exit(RADIO_GONE);
}

static void listenToRadio() {
  for (;;) {
    uint8_t kind;
    hear(&kind, 1);
    if (kind == 4) {
      uint8_t head[2];
      hear(head, sizeof(head));
      uint8_t* event;
      while ((event = static_cast<uint8_t*>(ble_transport_alloc_evt(0))) == nullptr) delay(1);
      memcpy(event, head, sizeof(head));
      hear(event + sizeof(head), head[1]);
      ble_transport_to_hs_evt(event);
      continue;
    }
    uint8_t head[4];
    hear(head, sizeof(head));
    std::vector<uint8_t> body(head[2] | head[3] << 8);
    hear(body.data(), body.size());
    os_mbuf* packet;
    while ((packet = ble_transport_alloc_acl_from_ll()) == nullptr) delay(1);
    os_mbuf_append(packet, head, sizeof(head));
    os_mbuf_append(packet, body.data(), body.size());
    ble_transport_to_hs_acl(packet);
  }
}

static void joinRadio() {
  radio = socket(AF_INET, SOCK_STREAM, 0);
  sockaddr_in place{};
  place.sin_family = AF_INET;
  place.sin_port = htons(atoi(getenv("BOARD_RADIO")));
  place.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(radio, reinterpret_cast<sockaddr*>(&place), sizeof(place)) != 0) _exit(RADIO_GONE);
  std::thread(listenToRadio).detach();
}

extern "C" {
QueueHandle_t xQueueCreate(unsigned room, unsigned size) {
  Queue* queue = new Queue;
  queue->room = room;
  queue->size = size;
  return queue;
}

BaseType_t xQueueSend(QueueHandle_t handle, const void* item, TickType_t) {
  Queue& queue = *static_cast<Queue*>(handle);
  std::lock_guard held(queue.lock);
  if (queue.items.size() >= queue.room) return pdFALSE;
  const char* from = static_cast<const char*>(item);
  queue.items.emplace_back(from, from + queue.size);
  queue.bell.notify_one();
  return pdTRUE;
}

BaseType_t xQueueReceive(QueueHandle_t handle, void* item, TickType_t wait) {
  Queue& queue = *static_cast<Queue*>(handle);
  std::unique_lock held(queue.lock);
  if (!waitFor(queue.bell, held, wait, [&] { return !queue.items.empty(); })) return pdFALSE;
  memcpy(item, queue.items.front().data(), queue.size);
  queue.items.pop_front();
  return pdTRUE;
}

BaseType_t xQueueReset(QueueHandle_t handle) {
  Queue& queue = *static_cast<Queue*>(handle);
  std::lock_guard held(queue.lock);
  queue.items.clear();
  return pdTRUE;
}

TaskHandle_t xTaskGetCurrentTaskHandle() {
  static thread_local Task task;
  return &task;
}

BaseType_t xTaskNotifyGive(TaskHandle_t handle) {
  Task& task = *static_cast<Task*>(handle);
  std::lock_guard held(task.lock);
  task.value++;
  task.bell.notify_one();
  return pdTRUE;
}

uint32_t ulTaskNotifyTake(BaseType_t, TickType_t wait) {
  Task& task = *static_cast<Task*>(xTaskGetCurrentTaskHandle());
  std::unique_lock held(task.lock);
  waitFor(task.bell, held, wait, [&] { return task.value > 0; });
  return std::exchange(task.value, 0);
}

uint32_t ulTaskNotifyValueClear(TaskHandle_t handle, uint32_t bits) {
  Task& task = *static_cast<Task*>(handle);
  std::lock_guard held(task.lock);
  const uint32_t before = task.value;
  task.value &= ~bits;
  return before;
}

void nimble_port_freertos_init(TaskFunction_t run) {
  joinRadio();
  std::thread(ringAlarms).detach();
  std::thread(run, nullptr).detach();
}
void nimble_port_freertos_deinit() {}
int nimble_port_stop() { return 0; }
int nimble_port_deinit() { return 0; }
int ble_phy_tx_power_get() { return 0; }
int ble_phy_tx_power_set(int) { return 0; }

bool ble_npl_os_started() { return true; }
void* ble_npl_get_current_task_id() { return xTaskGetCurrentTaskHandle(); }

void ble_npl_eventq_init(ble_npl_eventq* queue) { queue->q = new Events; }
void ble_npl_eventq_deinit(ble_npl_eventq*) {}
ble_npl_event* ble_npl_eventq_get(ble_npl_eventq* queue, ble_npl_time_t wait) {
  Events& here = events(queue);
  std::unique_lock held(here.lock);
  if (!waitFor(here.bell, held, wait, [&] { return !here.waiting.empty(); })) return nullptr;
  ble_npl_event* event = here.waiting.front();
  here.waiting.pop_front();
  event->queued = false;
  return event;
}
void ble_npl_eventq_put(ble_npl_eventq* queue, ble_npl_event* event) {
  Events& here = events(queue);
  std::lock_guard held(here.lock);
  if (event->queued) return;
  event->queued = true;
  here.waiting.push_back(event);
  here.bell.notify_one();
}
void ble_npl_eventq_remove(ble_npl_eventq* queue, ble_npl_event* event) {
  Events& here = events(queue);
  std::lock_guard held(here.lock);
  std::erase(here.waiting, event);
  event->queued = false;
}
bool ble_npl_eventq_is_empty(ble_npl_eventq* queue) {
  std::lock_guard held(events(queue).lock);
  return events(queue).waiting.empty();
}
void ble_npl_event_init(ble_npl_event* event, ble_npl_event_fn* act, void* arg) { *event = {act, arg, false}; }
void ble_npl_event_deinit(ble_npl_event*) {}
bool ble_npl_event_is_queued(ble_npl_event* event) { return event->queued; }
void* ble_npl_event_get_arg(ble_npl_event* event) { return event->arg; }
void ble_npl_event_set_arg(ble_npl_event* event, void* arg) { event->arg = arg; }
void ble_npl_event_run(ble_npl_event* event) { event->act(event); }

ble_npl_error_t ble_npl_mutex_init(ble_npl_mutex* one) {
  one->kept = new std::recursive_timed_mutex;
  return BLE_NPL_OK;
}
ble_npl_error_t ble_npl_mutex_deinit(ble_npl_mutex*) { return BLE_NPL_OK; }
ble_npl_error_t ble_npl_mutex_pend(ble_npl_mutex* one, ble_npl_time_t wait) {
  if (wait != BLE_NPL_TIME_FOREVER) return mutex(one).try_lock_for(milliseconds(wait)) ? BLE_NPL_OK : BLE_NPL_TIMEOUT;
  mutex(one).lock();
  return BLE_NPL_OK;
}
ble_npl_error_t ble_npl_mutex_release(ble_npl_mutex* one) {
  mutex(one).unlock();
  return BLE_NPL_OK;
}

ble_npl_error_t ble_npl_sem_init(ble_npl_sem* one, uint16_t tokens) {
  Count* made = new Count;
  made->left = tokens;
  one->kept = made;
  return BLE_NPL_OK;
}
ble_npl_error_t ble_npl_sem_deinit(ble_npl_sem*) { return BLE_NPL_OK; }
ble_npl_error_t ble_npl_sem_pend(ble_npl_sem* one, ble_npl_time_t wait) {
  Count& here = count(one);
  std::unique_lock held(here.lock);
  if (!waitFor(here.bell, held, wait, [&] { return here.left > 0; })) return BLE_NPL_TIMEOUT;
  here.left--;
  return BLE_NPL_OK;
}
ble_npl_error_t ble_npl_sem_release(ble_npl_sem* one) {
  std::lock_guard held(count(one).lock);
  count(one).left++;
  count(one).bell.notify_one();
  return BLE_NPL_OK;
}
uint16_t ble_npl_sem_get_count(ble_npl_sem* one) { return count(one).left; }

int ble_npl_callout_init(ble_npl_callout* one, ble_npl_eventq* queue, ble_npl_event_fn* act, void* arg) {
  std::lock_guard held(alarmLock);
  *one = {{act, arg, false}, queue, 0, false};
  if (std::find(alarms.begin(), alarms.end(), one) == alarms.end()) alarms.push_back(one);
  return 0;
}
void ble_npl_callout_deinit(ble_npl_callout* one) {
  std::lock_guard held(alarmLock);
  std::erase(alarms, one);
}
ble_npl_error_t ble_npl_callout_reset(ble_npl_callout* one, ble_npl_time_t ticks) {
  std::lock_guard held(alarmLock);
  one->due = millis() + ticks;
  one->active = true;
  alarmBell.notify_one();
  return BLE_NPL_OK;
}
void ble_npl_callout_stop(ble_npl_callout* one) {
  std::lock_guard held(alarmLock);
  one->active = false;
}
bool ble_npl_callout_is_active(ble_npl_callout* one) { return one->active; }
ble_npl_time_t ble_npl_callout_get_ticks(ble_npl_callout* one) { return one->due; }
ble_npl_time_t ble_npl_callout_remaining_ticks(ble_npl_callout* one, ble_npl_time_t now) {
  return static_cast<int32_t>(one->due - now) > 0 ? one->due - now : 0;
}
void ble_npl_callout_set_arg(ble_npl_callout* one, void* arg) { one->event.arg = arg; }

ble_npl_time_t ble_npl_time_get() { return millis(); }
ble_npl_error_t ble_npl_time_ms_to_ticks(uint32_t ms, ble_npl_time_t* ticks) {
  *ticks = ms;
  return BLE_NPL_OK;
}
ble_npl_error_t ble_npl_time_ticks_to_ms(ble_npl_time_t ticks, uint32_t* ms) {
  *ms = ticks;
  return BLE_NPL_OK;
}
ble_npl_time_t ble_npl_time_ms_to_ticks32(uint32_t ms) { return ms; }
uint32_t ble_npl_time_ticks_to_ms32(ble_npl_time_t ticks) { return ticks; }
void ble_npl_time_delay(ble_npl_time_t ticks) { delay(ticks); }

static std::recursive_mutex critical;
static int depth = 0;
uint32_t ble_npl_hw_enter_critical() {
  critical.lock();
  return ++depth;
}
void ble_npl_hw_exit_critical(uint32_t) {
  depth--;
  critical.unlock();
}
bool ble_npl_hw_is_in_critical() { return depth > 0; }

static int keepPairing() {
  keep("our-secs", ble_store_config_our_secs, ble_store_config_num_our_secs * sizeof(ble_store_config_our_secs[0]));
  keep("peer-secs", ble_store_config_peer_secs, ble_store_config_num_peer_secs * sizeof(ble_store_config_peer_secs[0]));
  keep("cccds", ble_store_config_cccds, ble_store_config_num_cccds * sizeof(ble_store_config_cccds[0]));
  return 0;
}
void ble_store_config_conf_init() {
  ble_store_config_num_our_secs = recall("our-secs", ble_store_config_our_secs, sizeof(ble_store_config_our_secs)) / sizeof(ble_store_config_our_secs[0]);
  ble_store_config_num_peer_secs = recall("peer-secs", ble_store_config_peer_secs, sizeof(ble_store_config_peer_secs)) / sizeof(ble_store_config_peer_secs[0]);
  ble_store_config_num_cccds = recall("cccds", ble_store_config_cccds, sizeof(ble_store_config_cccds)) / sizeof(ble_store_config_cccds[0]);
}
int ble_store_config_persist_our_secs() { return keepPairing(); }
int ble_store_config_persist_peer_secs() { return keepPairing(); }
int ble_store_config_persist_cccds() { return keepPairing(); }
int ble_store_config_persist_csfcs() { return 0; }
int ble_store_config_persist_local_irk() { return 0; }
int ble_store_config_persist_rpa_recs() { return 0; }

int ble_transport_to_ll_cmd_impl(void* command) {
  const uint8_t* from = static_cast<uint8_t*>(command);
  say(1, {from, from + 3 + from[2]});
  ble_transport_free(command);
  return 0;
}
int ble_transport_to_ll_acl_impl(os_mbuf* packet) {
  std::vector<uint8_t> body(OS_MBUF_PKTLEN(packet));
  os_mbuf_copydata(packet, 0, body.size(), body.data());
  os_mbuf_free_chain(packet);
  say(2, body);
  return 0;
}
int ble_transport_to_ll_iso_impl(os_mbuf* packet) {
  os_mbuf_free_chain(packet);
  return 0;
}
}

void setup();
void loop();

int main() {
  recall("restart", __start_kept_over_restart, keptOverRestart());
  setup();
  unlink(memory("restart").c_str());
  for (;;) loop();
}
