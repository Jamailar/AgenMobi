#include "MultiPeerMouse.h"
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>
#include <esp_mac.h>
#include <errno.h>
#include <limits.h>
#include <freertos/semphr.h>
#include <nimble/porting/nimble/include/nimble/nimble_port.h>

namespace {
static_assert(CONFIG_BT_NIMBLE_MAX_CONNECTIONS >= 2, "At least two BLE links required");
static_assert(CONFIG_BT_NIMBLE_MAX_BONDS >= 2, "At least two persistent bonds required");
constexpr size_t kMaxPeers = CONFIG_BT_NIMBLE_MAX_CONNECTIONS;
constexpr uint32_t kHoldLeaseMs = 1000;
constexpr uint32_t kReportPaceMs = 12;

char deviceName[32];
char deviceId[13];
char commandLine[48];
size_t commandLength = 0;
bool commandOverflow = false;
bool initialized = false;
NimBLEServer* server = nullptr;
NimBLECharacteristic* inputReport = nullptr;

// Exactly the HijelBLEMouse(…, 3, false) descriptor: no report ID, four bytes
// (buttons, relative X, relative Y, wheel). Preserve the existing iOS bond/cache.
uint8_t reportMap[] = {
  0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
  0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x95, 0x03, 0x15, 0x00,
  0x25, 0x01, 0x75, 0x01, 0x81, 0x02, 0x95, 0x05, 0x75, 0x01,
  0x81, 0x03, 0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38,
  0x15, 0x81, 0x25, 0x7F, 0x75, 0x08, 0x95, 0x03, 0x81, 0x06,
  0xC0, 0xC0
};

struct Peer {
  uint16_t handle = BLE_HS_CONN_HANDLE_NONE;
  uint32_t generation = 0;
  uint32_t holdDeadline = 0;
  bool subscribed = false;
  bool ready = false;
  uint8_t pressedButtons = 0;
  bool closing = false;
  char identity[13] = {};
};
Peer peers[kMaxPeers];
uint32_t nextGeneration = 0;

// All peer state and HID sends run on the NimBLE host queue, together with
// connection/security/subscription callbacks. A handle cannot be reused between
// validating its identity and enqueueing its report. Serial never owns a Peer.
struct Request {
  char operation = 0;
  char identity[13] = {};
  int x = 0;
  int y = 0;
  uint32_t generation = 0;
  char response[64 + 13 * kMaxPeers] = {};
};
Request request;
ble_npl_event commandEvent;
ble_npl_callout leaseTimer;
SemaphoreHandle_t commandDone = nullptr;

Peer* peerByHandle(uint16_t handle) {
  if (handle == BLE_HS_CONN_HANDLE_NONE) return nullptr;
  for (auto& peer : peers) if (peer.handle == handle) return &peer;
  return nullptr;
}

void advertiseIfRoom() {
  if (server->getConnectedCount() < kMaxPeers) NimBLEDevice::startAdvertising();
}

bool bondedIdentity(const NimBLEConnInfo& info, char* result) {
  if (!info.isEncrypted() || !info.isBonded()) return false;
  const NimBLEAddress current = info.getIdAddress();
  for (int i = 0; i < NimBLEDevice::getNumBonds(); ++i) {
    const NimBLEAddress saved = NimBLEDevice::getBondedAddress(i);
    // Resolved identity address types 2/3 correspond to public/random 0/1.
    if ((current.getType() & 1) != (saved.getType() & 1) ||
        memcmp(current.getVal(), saved.getVal(), 6) != 0) continue;
    String identity(saved.toString().c_str());
    identity.replace(":", "");
    identity.toUpperCase();
    if (identity.length() != 12) return false;
    memcpy(result, identity.c_str(), 13);
    return true;
  }
  return false;
}

bool sendReport(Peer& peer, uint8_t buttons, int8_t x = 0, int8_t y = 0, int8_t wheel = 0) {
  // Never use the notify() default handle (which broadcasts).
  if (peer.handle == BLE_HS_CONN_HANDLE_NONE || !peer.subscribed || peer.closing) return false;
  const uint8_t report[] = {buttons, static_cast<uint8_t>(x), static_cast<uint8_t>(y), static_cast<uint8_t>(wheel)};
  return inputReport->notify(report, sizeof(report), peer.handle);
}

void closePeer(Peer& peer) {
  peer.closing = true;
  peer.ready = false;
  server->disconnect(peer.handle);
}

bool refreshPeer(Peer& peer) {
  if (peer.handle == BLE_HS_CONN_HANDLE_NONE || peer.closing || !peer.subscribed) return false;
  const auto info = server->getPeerInfoByHandle(peer.handle);
  char identity[13];
  if (!bondedIdentity(info, identity)) {
    peer.ready = false;
    if (peer.pressedButtons) closePeer(peer);
    return false;
  }
  if (peer.identity[0] && strcmp(peer.identity, identity) != 0) {
    closePeer(peer);
    return false;
  }
  memcpy(peer.identity, identity, sizeof(peer.identity));
  if (!peer.ready) {
    // Fresh/restored subscriptions first receive neutral state. A held button
    // or a motion delta is never carried across a reconnection.
    if (!sendReport(peer, 0)) return false;
    peer.pressedButtons = 0;
    peer.ready = true;
  }
  return true;
}

bool releaseButton(Peer& peer) {
  if (!sendReport(peer, 0)) {
    // If a release cannot be enqueued, terminate this link instead of silently
    // leaving a button held. A future connection starts with a neutral report.
    closePeer(peer);
    return false;
  }
  peer.pressedButtons = 0;
  peer.holdDeadline = 0;
  return true;
}

void maintainLeases(ble_npl_event*) {
  for (auto& peer : peers) {
    if (peer.closing) {
      // Retry if an earlier terminate command was temporarily rejected.
      server->disconnect(peer.handle);
    } else if (peer.pressedButtons && refreshPeer(peer) &&
               static_cast<int32_t>(millis() - peer.holdDeadline) >= 0) {
      releaseButton(peer);
    }
  }
  ble_npl_callout_reset(&leaseTimer, ble_npl_time_ms_to_ticks32(50));
}

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer* currentServer, NimBLEConnInfo& info) override {
    for (auto& peer : peers) {
      if (peer.handle != BLE_HS_CONN_HANDLE_NONE) continue;
      peer = Peer{};
      peer.handle = info.getConnHandle();
      peer.generation = ++nextGeneration;
      if (!peer.generation) peer.generation = ++nextGeneration;
      currentServer->updateConnParams(peer.handle, 32, 32, 0, 300);
      // Advertising stops on a connection; restart so another phone can pair.
      advertiseIfRoom();
      return;
    }
    currentServer->disconnect(info.getConnHandle());
  }

  void onDisconnect(NimBLEServer*, NimBLEConnInfo& info, int) override {
    if (auto* peer = peerByHandle(info.getConnHandle())) *peer = Peer{};
    advertiseIfRoom();
  }

  void onAuthenticationComplete(NimBLEConnInfo& info) override {
    auto* peer = peerByHandle(info.getConnHandle());
    if (!peer) return;
    if (!info.isEncrypted() || !info.isBonded()) { closePeer(*peer); return; }
    server->updateConnParams(peer->handle, 6, 6, 0, 300);
    refreshPeer(*peer);
  }
};
ServerCallbacks serverCallbacks;

class ReportCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic*, NimBLEConnInfo& info, uint16_t value) override {
    auto* peer = peerByHandle(info.getConnHandle());
    if (!peer) return;
    peer->subscribed = (value & 1) != 0;
    if (!peer->subscribed) {
      peer->ready = false;
      if (peer->pressedButtons) closePeer(*peer);
      return;
    }
    refreshPeer(*peer);
  }
};
ReportCallbacks reportCallbacks;

Peer* uniquePeer(const char* identity) {
  Peer* found = nullptr;
  for (auto& peer : peers) {
    if (!peer.ready || peer.closing || strcmp(peer.identity, identity) != 0) continue;
    if (found) return nullptr; // Fail closed if the 12-hex token is ambiguous.
    found = &peer;
  }
  return found;
}

void runCommandOnHost(ble_npl_event*) {
  for (auto& peer : peers) refreshPeer(peer);
  strcpy(request.response, "ERR peer unavailable");
  if (request.operation == '@') {
    strcpy(request.response, "PEERS ");
    bool any = false;
    for (const auto& peer : peers) {
      if (!peer.ready || uniquePeer(peer.identity) != &peer) continue;
      if (any) strcat(request.response, ",");
      strcat(request.response, peer.identity);
      any = true;
    }
    if (!any) strcat(request.response, "-");
  } else if (request.operation == '!') {
    unsigned ready = 0, subscribed = 0;
    for (const auto& peer : peers) { ready += peer.ready; subscribed += peer.subscribed; }
    snprintf(request.response, sizeof(request.response), "BLE bonds=%d links=%d ready=%u subscribed=%u max=%u",
             NimBLEDevice::getNumBonds(), server->getConnectedCount(), ready, subscribed, unsigned(kMaxPeers));
  } else {
    Peer* peer = uniquePeer(request.identity);
    if (peer && request.generation && peer->generation != request.generation) peer = nullptr;
    if (peer) {
      bool sent = false;
      const uint8_t buttons = peer->pressedButtons;
      switch (request.operation) {
        case 'w': sent = sendReport(*peer, buttons, 0, -32); break;
        case 'a': sent = sendReport(*peer, buttons, -32, 0); break;
        case 's': sent = sendReport(*peer, buttons, 0, 32); break;
        case 'd': sent = sendReport(*peer, buttons, 32, 0); break;
        case 'm': sent = sendReport(*peer, buttons, request.x, request.y); break;
        case 'r': sent = sendReport(*peer, buttons, 0, 0, request.x); break;
        case 'c':
          sent = sendReport(*peer, 1);
          if (sent) peer->pressedButtons = 1;
          break;
        case 'k':
          sent = sendReport(*peer, 1 << (request.x - 1));
          if (sent) peer->pressedButtons = 1 << (request.x - 1);
          break;
        case 'b':
          if (request.x == 0) sent = releaseButton(*peer);
          else { sent = sendReport(*peer, 1); if (sent) peer->pressedButtons = 1; }
          break;
        case 'e': sent = releaseButton(*peer); break; // Internal click release only.
      }
      if (sent) {
        request.generation = peer->generation;
        if (peer->pressedButtons) peer->holdDeadline = millis() + kHoldLeaseMs;
      }
      strcpy(request.response, sent ? "OK" : "ERR report not sent");
    }
  }
  xSemaphoreGive(commandDone);
}

void dispatch() {
  ble_npl_eventq_put(nimble_port_get_dflt_eventq(), &commandEvent);
  // One command in flight. Never timeout/reuse memory still owned by BLE;
  // doing so could turn a delayed click into a different command or peer.
  xSemaphoreTake(commandDone, portMAX_DELAY);
}

bool parseSignedField(const char*& cursor, int& value) {
  if (*cursor != ' ') return false;
  ++cursor;
  if (!*cursor || *cursor == ' ') return false;
  errno = 0;
  char* end = nullptr;
  const long parsed = strtol(cursor, &end, 10);
  if (errno == ERANGE || end == cursor || parsed < INT_MIN || parsed > INT_MAX) return false;
  value = static_cast<int>(parsed);
  cursor = end;
  return true;
}

bool parsePeerField(const char*& cursor, char peer[13]) {
  if (*cursor != ' ') return false;
  ++cursor;
  if (strlen(cursor) != 12) return false;
  for (int i = 0; i < 12; ++i) {
    char digit = cursor[i];
    if (digit >= 'a' && digit <= 'f') digit -= 'a' - 'A';
    if (!((digit >= '0' && digit <= '9') || (digit >= 'A' && digit <= 'F'))) return false;
    peer[i] = digit;
  }
  peer[12] = '\0';
  return true;
}

void handleCommand(const char* command) {
  if (strcmp(command, "#") == 0 && deviceId[0]) { Serial.printf("C3 %s\n", deviceId); return; }
  if (strcmp(command, "v") == 0) { Serial.println("Pointer 4"); return; }
  if (!initialized) { Serial.println("ERR BLE not initialized"); return; }
  request = Request{};
  request.operation = command[0];
  if (strcmp(command, "@") != 0 && strcmp(command, "!") != 0) {
    const char* cursor = command + 1;
    bool valid = true;
    switch (command[0]) {
      case 'm': valid = parseSignedField(cursor, request.x) && parseSignedField(cursor, request.y); break;
      case 'b': case 'r': case 'k': valid = parseSignedField(cursor, request.x); break;
      case 'w': case 'a': case 's': case 'd': case 'c': break;
      default: valid = false; break;
    }
    if (!valid || !parsePeerField(cursor, request.identity) || request.x < -127 || request.x > 127 ||
        request.y < -127 || request.y > 127 || (command[0] == 'b' && request.x != 0 && request.x != 1) ||
        (command[0] == 'k' && request.x != 2 && request.x != 3)) {
      Serial.println("ERR command syntax, range or peer ID");
      return;
    }
  }
  const bool click = request.operation == 'c' || request.operation == 'k';
  if (click) {
    // End an existing drag before clicking, without touching other peers.
    request.operation = 'e';
    dispatch();
    if (strcmp(request.response, "OK") != 0) { Serial.println(request.response); return; }
    delay(kReportPaceMs);
    request.operation = command[0];
  }
  dispatch();
  if (click && strcmp(request.response, "OK") == 0) {
    delay(70);
    request.operation = 'e';
    // Same peer AND same connection generation as press. A recycled handle
    // cannot receive this release, and a failed release closes the old link.
    dispatch();
    if (strcmp(request.response, "OK") != 0) {
      Serial.println("ERR click release failed; connection closed or changed");
      return;
    }
  }
  if (strchr("wasdmbr", command[0])) delay(kReportPaceMs);
  Serial.println(request.response);
}
} // namespace

void setupMultiPeerMouse() {
  Serial.begin(115200);
  uint8_t baseMac[6];
  if (esp_efuse_mac_get_default(baseMac) != ESP_OK) return;
  snprintf(deviceId, sizeof(deviceId), "%02X%02X%02X%02X%02X%02X",
           baseMac[0], baseMac[1], baseMac[2], baseMac[3], baseMac[4], baseMac[5]);
  snprintf(deviceName, sizeof(deviceName), "AgenMobi C3 %02X%02X%02X", baseMac[3], baseMac[4], baseMac[5]);

  NimBLEDevice::init(deviceName);
  NimBLEDevice::setPower(9);
  NimBLEDevice::setSecurityAuth(BLE_SM_PAIR_AUTHREQ_BOND | BLE_SM_PAIR_AUTHREQ_SC);
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
  server = NimBLEDevice::createServer();
  server->setCallbacks(&serverCallbacks, false);
  server->advertiseOnDisconnect(false);
  auto* hid = new NimBLEHIDDevice(server);
  hid->setManufacturer("AgenMobi");
  hid->setPnp(0x02, 0x05AC, 0x0000, 0x0001);
  hid->setHidInfo(0x00, 0x01);
  hid->setReportMap(reportMap, sizeof(reportMap));
  inputReport = hid->getInputReport(0);
  inputReport->setCallbacks(&reportCallbacks);
  const uint8_t neutral[4] = {};
  inputReport->setValue(neutral, sizeof(neutral));
  hid->setBatteryLevel(100, false);
  hid->startServices();

  commandDone = xSemaphoreCreateBinary();
  if (!commandDone) return;
  ble_npl_event_init(&commandEvent, runCommandOnHost, nullptr);
  ble_npl_callout_init(&leaseTimer, nimble_port_get_dflt_eventq(), maintainLeases, nullptr);
  ble_npl_callout_reset(&leaseTimer, ble_npl_time_ms_to_ticks32(50));
  auto* advertising = NimBLEDevice::getAdvertising();
  advertising->setAppearance(0x03C2);
  advertising->setName(deviceName);
  advertising->addServiceUUID(hid->getHidService()->getUUID());
  advertising->addServiceUUID(hid->getBatteryService()->getUUID());
  advertising->enableScanResponse(true);
  initialized = advertising->start();
}

void loopMultiPeerMouse() {
  if (!Serial.available()) { delay(1); return; }
  const int character = Serial.read();
  if (character == '\r') return;
  if (character == '\n') {
    if (commandOverflow) Serial.println("ERR command too long");
    else if (commandLength) {
      commandLine[commandLength] = '\0';
      handleCommand(commandLine);
    }
    commandLength = 0;
    commandOverflow = false;
  } else if (character == 0) {
    commandOverflow = true; // Embedded NUL must never truncate into valid input.
  } else if (commandLength < sizeof(commandLine) - 1) {
    commandLine[commandLength++] = character;
  } else {
    commandOverflow = true;
  }
}
