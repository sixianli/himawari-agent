#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>
#include <Preferences.h>
#include <esp_mac.h>
#include <esp_system.h>

#include <algorithm>

#include "hand_logic.h"

static constexpr uint8_t KEY_ENTER = 0x28;
static constexpr uint32_t REPORT_GAP_MS = 25;
static constexpr const char* COMMAND_SERVICE = "4c1f0001-6d2a-4b53-9f0e-5a1c7e3b9d10";
static constexpr const char* COMMAND_CHARACTERISTIC = "4c1f0002-6d2a-4b53-9f0e-5a1c7e3b9d10";
static constexpr const char* REPLY_CHARACTERISTIC = "4c1f0003-6d2a-4b53-9f0e-5a1c7e3b9d10";

static constexpr const char* WAKE_SERVICE = "4c1f0011-6d2a-4b53-9f0e-5a1c7e3b9d10";
static constexpr const char* WAKE_CHARACTERISTIC = "4c1f0012-6d2a-4b53-9f0e-5a1c7e3b9d10";
static constexpr uint32_t WORK_REQUEST = 0x48414E44;

struct Command {
  char text[hand::LONGEST_ORDER];
};

static QueueHandle_t commands;
static NimBLECharacteristic* mouseInput;
static NimBLECharacteristic* keyboardInput;
static NimBLECharacteristic* touchInput;
static NimBLECharacteristic* textInput;
static NimBLECharacteristic* buttonInput;
static NimBLECharacteristic* reply;
static volatile uint32_t stopEpoch = 0;
static volatile bool encrypted = false;
static RTC_NOINIT_ATTR uint32_t requested;
static bool resting = false;
static bool pairing = false;
static volatile bool wakeAsked = false;
static volatile bool appListening = false;
static volatile bool appCame = false;
static volatile uint32_t appChangedAt = 0;
static volatile uint32_t orderedAt = 0;
static hand::Numbered numbered;
static uint8_t heldButtons = 0;
static uint32_t pressedAt = 0;

static bool sendMouse(int x, int y, int wheel, uint32_t gap = REPORT_GAP_MS) {
  if (!encrypted) return false;
  const uint8_t report[hand::MOUSE_BYTES] = {heldButtons, static_cast<uint8_t>(static_cast<int8_t>(x)),
                             static_cast<uint8_t>(static_cast<int8_t>(y)),
                             static_cast<uint8_t>(static_cast<int8_t>(wheel))};
  mouseInput->setValue(report, sizeof(report));
  const bool sent = mouseInput->notify();
  delay(gap);
  return sent;
}

static bool sendKeys(uint8_t modifiers, uint8_t key) {
  if (!encrypted) return false;
  const uint8_t report[hand::KEYBOARD_BYTES] = {modifiers, 0, key, 0, 0, 0, 0, 0};
  keyboardInput->setValue(report, sizeof(report));
  const bool sent = keyboardInput->notify();
  delay(REPORT_GAP_MS);
  return sent;
}

static bool notifyAll(NimBLECharacteristic* input, const uint8_t* report, size_t size) {
  if (!encrypted) return false;
  input->setValue(report, size);
  for (int attempt = 0; attempt < 5; attempt++) {
    if (input->notify()) return true;
    delay(8);
  }
  return false;
}

static bool finger(bool down, int x, int y) {
  uint8_t report[hand::TOUCH_BYTES];
  hand::touchReport(report, down, x, y);
  return notifyAll(touchInput, report, sizeof(report));
}

static bool liftFinger(int x, int y) {
  const bool lifted = finger(false, x, y);
  delay(12);
  const uint8_t nothing[hand::TOUCH_BYTES] = {};
  return notifyAll(touchInput, nothing, sizeof(nothing)) && lifted;
}

static bool tapAt(int x, int y, int holdMs) {
  const uint32_t epoch = stopEpoch;
  if (!finger(true, x, y)) {
    liftFinger(x, y);
    return false;
  }
  const uint32_t from = millis();
  while (millis() - from < static_cast<uint32_t>(holdMs) && epoch == stopEpoch) delay(5);
  return liftFinger(x, y) && epoch == stopEpoch;
}

static bool swipe(int x, int y, int toX, int toY, int ms) {
  const uint32_t epoch = stopEpoch;
  const int frames = std::max(2, ms / 16);
  int atX = x;
  int atY = y;
  bool sent = finger(true, x, y);
  for (int frame = 1; frame <= frames && sent && epoch == stopEpoch; frame++) {
    delay(16);
    atX = x + (toX - x) * frame / frames;
    atY = y + (toY - y) * frame / frames;
    sent = finger(true, atX, atY);
  }
  return liftFinger(atX, atY) && sent && epoch == stopEpoch;
}

static bool typeText(const char* text) {
  uint16_t units[hand::LONGEST_ORDER];
  const int count = hand::toUtf16(text, units, hand::LONGEST_ORDER);
  if (count <= 0) return false;
  const uint32_t epoch = stopEpoch;
  const uint8_t nothing[hand::TEXT_BYTES] = {};
  for (int i = 0; i < count; i++) {
    if (epoch != stopEpoch) return false;
    const uint8_t report[hand::TEXT_BYTES] = {static_cast<uint8_t>(units[i] & 0xFF), static_cast<uint8_t>(units[i] >> 8)};
    const bool pressed = notifyAll(textInput, report, sizeof(report));
    delay(10);
    const bool released = notifyAll(textInput, nothing, sizeof(nothing));
    delay(10);
    if (!pressed || !released) return false;
  }
  return true;
}

static bool pressHome() {
  const uint8_t down = 1;
  const uint8_t up = 0;
  const bool pressed = notifyAll(buttonInput, &down, 1);
  delay(60);
  return notifyAll(buttonInput, &up, 1) && pressed;
}

static bool pressEnter() {
  const bool pressed = sendKeys(0, KEY_ENTER);
  delay(40);
  return sendKeys(0, 0) && pressed;
}

static bool walkBy(int x, int y, int step, uint32_t gap) {
  const uint32_t epoch = stopEpoch;
  for (int left = abs(x); left > 0; left--) {
    if (epoch != stopEpoch || !sendMouse(x > 0 ? step : -step, 0, 0, gap)) return false;
  }
  for (int left = abs(y); left > 0; left--) {
    if (epoch != stopEpoch || !sendMouse(0, y > 0 ? step : -step, 0, gap)) return false;
  }
  return true;
}

static bool moveBy(int x, int y) {
  const uint32_t epoch = stopEpoch;
  while (x != 0 || y != 0) {
    if (epoch != stopEpoch) return false;
    const int stepX = std::clamp(x, -127, 127);
    const int stepY = std::clamp(y, -127, 127);
    if (!sendMouse(stepX, stepY, 0)) return false;
    x -= stepX;
    y -= stepY;
  }
  return true;
}

static bool setHeld(bool held) {
  heldButtons = held ? 1 : 0;
  pressedAt = millis();
  return sendMouse(0, 0, 0);
}

static bool clickMouse() {
  const bool pressed = setHeld(true);
  delay(60);
  return setHeld(false) && pressed;
}

static bool run(const hand::Order& order) {
  switch (order.act) {
    case hand::Act::ping: return true;
    case hand::Act::tap:
    case hand::Act::hold: return tapAt(order.x, order.y, order.ms);
    case hand::Act::swipe: return swipe(order.x, order.y, order.toX, order.toY, order.ms);
    case hand::Act::type: return typeText(order.text);
    case hand::Act::enter: return pressEnter();
    case hand::Act::home: return pressHome();
    case hand::Act::walk: return walkBy(order.x, order.y, order.toX, order.ms);
    case hand::Act::move: return moveBy(order.x, order.y);
    case hand::Act::scroll: return sendMouse(0, 0, order.y);
    case hand::Act::down: return setHeld(true);
    case hand::Act::up: return setHeld(false);
    case hand::Act::click: return clickMouse();
    default: return false;
  }
}

class ConnectionEvents : public NimBLEServerCallbacks {
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override {
    if (appListening) appChangedAt = millis();
    appListening = false;
    encrypted = false;
    heldButtons = 0;
    stopEpoch = stopEpoch + 1;
    xQueueReset(commands);
    NimBLEDevice::startAdvertising();
  }
  void onAuthenticationComplete(NimBLEConnInfo& info) override {
    encrypted = info.isEncrypted();
    numbered.forget();
  }
};

class CommandEvents : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* characteristic, NimBLEConnInfo& info) override {
    if (!info.isEncrypted()) return;
    const NimBLEAttValue value = characteristic->getValue();
    Command command{};
    if (value.length() == 0 || value.length() >= sizeof(command.text)) return;
    memcpy(command.text, value.data(), value.length());
    orderedAt = millis();
    if (hand::read(command.text).act == hand::Act::stop) {
      stopEpoch = stopEpoch + 1;
      xQueueReset(commands);
      return;
    }
    xQueueSend(commands, &command, 0);
  }
};

class ReplyEvents : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic*, NimBLEConnInfo&, uint16_t value) override {
    appListening = value != 0;
    if (appListening) appCame = true;
    appChangedAt = millis();
  }
};

class WakeEvents : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* characteristic, NimBLEConnInfo&) override {
    const NimBLEAttValue value = characteristic->getValue();
    if (value.length() == 4 && memcmp(value.data(), "wake", 4) == 0) wakeAsked = true;
  }
};

class RestEvents : public NimBLEServerCallbacks {
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int) override { NimBLEDevice::startAdvertising(); }
};

static void restartInto(uint32_t next) {
  heldButtons = 0;
  if (encrypted) sendMouse(0, 0, 0);
  requested = next;
  delay(100);
  esp_restart();
}

static void appearAs(uint8_t mark) {
  uint8_t address[6];
  esp_read_mac(address, ESP_MAC_BT);
  address[0] ^= mark;
  address[1] ^= hand::REPORT_MAP_VERSION;
  address[5] |= 0xC0;
  NimBLEDevice::setOwnAddr(address);
  NimBLEDevice::setOwnAddrType(BLE_OWN_ADDR_RANDOM);
}

static void forgetOlderPairing() {
  Preferences kept;
  kept.begin("hand", false);
  if (kept.getUInt("map", 0) != hand::REPORT_MAP_VERSION) {
    NimBLEDevice::deleteAllBonds();
    kept.putUInt("map", hand::REPORT_MAP_VERSION);
  }
  kept.end();
}

static int noteLink(ble_gap_event* event, void*) {
  switch (event->type) {
    case BLE_GAP_EVENT_CONNECT:
      Serial.printf("link connected status=%d\n", event->connect.status);
      break;
    case BLE_GAP_EVENT_DISCONNECT:
      Serial.printf("link gone reason=%d\n", event->disconnect.reason);
      break;
    case BLE_GAP_EVENT_ENC_CHANGE:
      Serial.printf("link encrypted status=%d bonds=%d\n", event->enc_change.status, NimBLEDevice::getNumBonds());
      break;
    case BLE_GAP_EVENT_REPEAT_PAIRING:
      Serial.println("link paired again");
      break;
    case BLE_GAP_EVENT_SUBSCRIBE:
      Serial.printf("link listens handle=%d on=%d\n", event->subscribe.attr_handle, event->subscribe.cur_notify);
      break;
    default:
      break;
  }
  return 0;
}

static void beginResting() {
  appearAs(0x5A);
  NimBLEDevice::setDeviceName("Himawari Hand Rest");
  static RestEvents restEvents;
  static WakeEvents wakeEvents;
  NimBLEServer* server = NimBLEDevice::createServer();
  server->setCallbacks(&restEvents);
  NimBLEService* service = server->createService(WAKE_SERVICE);
  service->createCharacteristic(WAKE_CHARACTERISTIC, NIMBLE_PROPERTY::WRITE)->setCallbacks(&wakeEvents);
  server->start();
  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->addServiceUUID(WAKE_SERVICE);
  advertising->enableScanResponse(true);
  advertising->setName("Himawari Hand Rest");
  advertising->start();
}

static ConnectionEvents connectionEvents;
static CommandEvents commandEvents;
static ReplyEvents replyEvents;

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);
  commands = xQueueCreate(8, sizeof(Command));
  const bool workAsked = esp_reset_reason() == ESP_RST_SW && requested == WORK_REQUEST;
  requested = 0;
  NimBLEDevice::init("Himawari Hand");
  NimBLEDevice::setCustomGapHandler(noteLink);
  forgetOlderPairing();
  pairing = NimBLEDevice::getNumBonds() == 0;
  resting = !workAsked && !pairing;
  if (resting) {
    beginResting();
    return;
  }
  appearAs(0x3C);
  NimBLEDevice::setSecurityAuth(true, false, true);
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
  NimBLEServer* server = NimBLEDevice::createServer();
  server->setCallbacks(&connectionEvents);

  NimBLEHIDDevice* hid = new NimBLEHIDDevice(server);
  hid->setReportMap(const_cast<uint8_t*>(hand::REPORT_MAP), sizeof(hand::REPORT_MAP));
  hid->setManufacturer("Himawari");
  hid->setPnp(0x02, 0xE502, 0xA111, 0x0001);
  hid->setHidInfo(0x00, 0x01);
  hid->setBatteryLevel(100);
  mouseInput = hid->getInputReport(hand::MOUSE_REPORT_ID);
  keyboardInput = hid->getInputReport(hand::KEYBOARD_REPORT_ID);
  touchInput = hid->getInputReport(hand::TOUCH_REPORT_ID);
  textInput = hid->getInputReport(hand::TEXT_REPORT_ID);
  buttonInput = hid->getInputReport(hand::BUTTON_REPORT_ID);
  const uint8_t fingers = hand::SLOTS;
  hid->getFeatureReport(hand::TOUCH_LIMIT_REPORT_ID)->setValue(&fingers, 1);

  NimBLEService* service = server->createService(COMMAND_SERVICE);
  service->createCharacteristic(COMMAND_CHARACTERISTIC,
                                NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC)
      ->setCallbacks(&commandEvents);
  reply = service->createCharacteristic(REPLY_CHARACTERISTIC,
                                        NIMBLE_PROPERTY::NOTIFY | NIMBLE_PROPERTY::READ |
                                            NIMBLE_PROPERTY::READ_ENC);
  reply->setCallbacks(&replyEvents);
  server->start();

  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->setAppearance(HID_MOUSE);
  advertising->addServiceUUID(hid->getHidService()->getUUID());
  advertising->enableScanResponse(true);
  advertising->setName("Himawari Hand");
  advertising->start();
}

static uint32_t wireLines = 0;
static uint32_t reportedAt = 0;

static int offers(const char* service) {
  const NimBLEUUID wanted(service);
  return ble_gatts_find_svc(wanted.getBase(), nullptr) == 0 ? 1 : 0;
}

static void reportState() {
  if (millis() - reportedAt < 1000) return;
  reportedAt = millis();
  Serial.printf("alive up=%lu resting=%d bonds=%d encrypted=%d app=%d lines=%lu finger=%d orders=%d wake=%d\n",
                static_cast<unsigned long>(millis() / 1000), resting ? 1 : 0, NimBLEDevice::getNumBonds(),
                encrypted ? 1 : 0, appListening ? 1 : 0, static_cast<unsigned long>(wireLines),
                offers("1812"), offers(COMMAND_SERVICE), offers(WAKE_SERVICE));
}

static void readWire() {
  static Command line{};
  static size_t length = 0;
  while (Serial.available() > 0) {
    const char letter = static_cast<char>(Serial.read());
    if (letter == '\n') {
      line.text[length] = 0;
      wireLines++;
      if (length > 0) xQueueSend(commands, &line, 0);
      length = 0;
    } else if (length + 1 < sizeof(line.text)) {
      line.text[length++] = letter;
    }
  }
}

static bool appLeft() {
  hand::Attention app;
  app.pairing = pairing;
  app.listening = appListening;
  app.everCame = appCame;
  app.changedAt = appChangedAt;
  app.orderedAt = orderedAt;
  return hand::shouldRest(app, millis());
}

static void answer(const hand::Order& order, const char* words) {
  char line[48];
  snprintf(line, sizeof(line), "%d %s", order.id, words);
  reply->setValue(line);
  reply->notify();
  Serial.println(line);
}

void loop() {
  readWire();
  reportState();
  Command command{};
  if (resting) {
    if (xQueueReceive(commands, &command, pdMS_TO_TICKS(20)) == pdTRUE && hand::read(command.text).act == hand::Act::wake) wakeAsked = true;
    if (wakeAsked) restartInto(WORK_REQUEST);
    return;
  }
  if (appLeft()) restartInto(0);
  if (heldButtons != 0 && millis() - pressedAt > static_cast<uint32_t>(hand::LONGEST_PRESS_MS)) setHeld(false);
  if (xQueueReceive(commands, &command, pdMS_TO_TICKS(50)) != pdTRUE) return;
  const hand::Order order = hand::read(command.text);
  if (order.act == hand::Act::rest) restartInto(0);
  if (!numbered.isNew(order.id)) {
    answer(order, "repeated");
    return;
  }
  if (order.act == hand::Act::refused) {
    answer(order, "refused");
    return;
  }
  const bool done = run(order);
  orderedAt = millis();
  char words[32];
  snprintf(words, sizeof(words), "ok %s", hand::PROGRAM);
  answer(order, done ? (order.act == hand::Act::ping ? words : "ok") : "failed");
}
