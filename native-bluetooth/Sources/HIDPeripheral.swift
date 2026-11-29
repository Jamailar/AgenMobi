import CoreBluetooth
import Foundation

/// The Mac as a BLE keyboard + pointer (HID over GATT). Classic Bluetooth HID is out:
/// bluetoothd owns L2CAP PSM 17 and 19 on current macOS.
final class HIDPeripheral: NSObject, CBPeripheralManagerDelegate {
    static let shared = HIDPeripheral()

    let localName = "AgenMobi Mac Mouse"

    private let queue = DispatchQueue(label: "agenmobi.mac-mouse.bluetooth")
    private var manager: CBPeripheralManager!
    private var servicesToAdd: [CBMutableService] = []
    private var published = false

    private var inputs: [ReportID: CBMutableCharacteristic] = [:]
    private var keyboardOutput: CBMutableCharacteristic!
    private var controlPoint: CBMutableCharacteristic!
    private var protocolMode: CBMutableCharacteristic!
    private var batteryLevel: CBMutableCharacteristic!
    private var serviceChanged: CBMutableCharacteristic!

    private var centrals: [UUID: CBCentral] = [:]
    private var subscriptions: [UUID: Set<ObjectIdentifier>] = [:]
    private var generation: Int64 = 0
    private var peerGenerations: [UUID: Int64] = [:]
    private var pressedButtons: Set<UUID> = []

    private(set) var state: String = "starting"

    /// Called on the Bluetooth queue when a phone starts or stops listening for input.
    var onHostsChanged: (() -> Void)?

    func start() {
        queue.async {
            self.manager = CBPeripheralManager(delegate: self, queue: self.queue)
        }
    }

    /// Phones subscribed to at least one input report.
    var connectedHosts: [UUID] { queue.sync { hostsWithInput } }

    func status() -> [String: Any] {
        queue.sync {
            let reports: [(ReportID, String)] = [(.absolutePointer, "point"), (.relativeMouse, "move_click")]
            let hosts = centrals.keys.sorted { $0.uuidString < $1.uuidString }.map { host -> [String: Any] in
                let subscribed = subscriptions[host] ?? []
                var capabilities: [String: Bool] = [:]
                for (id, name) in reports {
                    capabilities[name] = inputs[id].map { subscribed.contains(ObjectIdentifier($0)) } ?? false
                }
                return ["uuid": host.uuidString, "generation": peerGenerations[host] ?? 0,
                        "capabilities": capabilities]
            }
            return ["bluetooth": state, "published": published,
                    "advertising": manager?.isAdvertising ?? false, "generation": generation, "hosts": hosts]
        }
    }

    private var hostsWithInput: [UUID] {
        let ids = Set(inputs.values.map(ObjectIdentifier.init))
        return subscriptions.filter { !$0.value.isDisjoint(with: ids) }.map(\.key)
    }

    /// True means CoreBluetooth accepted the targeted notification for this subscribed report.
    func send(_ id: ReportID, _ bytes: [UInt8], to host: UUID, generation expected: Int64,
              button: Bool? = nil, preserveButton: Bool = false) -> Bool {
        queue.sync {
            guard published, expected == peerGenerations[host],
                  let characteristic = inputs[id], let central = centrals[host],
                  subscriptions[host]?.contains(ObjectIdentifier(characteristic)) == true,
                  bytes.count == Self.length(id) else { return false }
            var report = bytes
            if preserveButton { report[0] = pressedButtons.contains(host) ? 1 : 0 }
            let accepted = manager.updateValue(Data(report), for: characteristic, onSubscribedCentrals: [central])
            if accepted, let button {
                if button { pressedButtons.insert(host) } else { pressedButtons.remove(host) }
            }
            return accepted
        }
    }

    // MARK: GATT database

    private static func sig(_ short: String) -> CBUUID {
        CBUUID(string: "0000\(short)-0000-1000-8000-00805F9B34FB")
    }

    private func buildServices() -> [CBMutableService] {
        serviceChanged = CBMutableCharacteristic(
            type: CBUUID(string: "2A05"), properties: [.indicate], value: nil, permissions: [.readable])
        let gatt = CBMutableService(type: Self.sig("1801"), primary: true)
        gatt.characteristics = [serviceChanged]

        let info = CBMutableCharacteristic(
            type: CBUUID(string: "2A4A"), properties: [.read],
            value: Data([0x11, 0x01, 0x00, 0x02]), permissions: [.readable])
        let reportMap = CBMutableCharacteristic(
            type: CBUUID(string: "2A4B"), properties: [.read],
            value: Data(HIDReportMap.descriptor), permissions: [.readEncryptionRequired])
        controlPoint = CBMutableCharacteristic(
            type: CBUUID(string: "2A4C"), properties: [.writeWithoutResponse],
            value: nil, permissions: [.writeEncryptionRequired])
        protocolMode = CBMutableCharacteristic(
            type: CBUUID(string: "2A4E"), properties: [.read, .writeWithoutResponse],
            value: nil, permissions: [.readable, .writeable])

        var characteristics: [CBMutableCharacteristic] = [info, reportMap, controlPoint, protocolMode]
        for id in [ReportID.keyboard, .absolutePointer, .relativeMouse, .consumer] {
            let report = CBMutableCharacteristic(
                type: CBUUID(string: "2A4D"), properties: [.read, .notify],
                value: nil, permissions: [.readEncryptionRequired])
            report.descriptors = [CBMutableDescriptor(type: CBUUID(string: "2908"), value: Data([id.rawValue, 1]))]
            inputs[id] = report
            characteristics.append(report)
        }
        keyboardOutput = CBMutableCharacteristic(
            type: CBUUID(string: "2A4D"), properties: [.read, .write, .writeWithoutResponse],
            value: nil, permissions: [.readEncryptionRequired, .writeEncryptionRequired])
        keyboardOutput.descriptors = [
            CBMutableDescriptor(type: CBUUID(string: "2908"), value: Data([ReportID.keyboard.rawValue, 2]))
        ]
        characteristics.append(keyboardOutput)

        let hid = CBMutableService(type: Self.sig("1812"), primary: true)
        hid.characteristics = characteristics

        let device = CBMutableService(type: Self.sig("180A"), primary: true)
        device.characteristics = [
            CBMutableCharacteristic(
                type: CBUUID(string: "2A29"), properties: [.read],
                value: Data("AgenMobi Mac Mouse".utf8), permissions: [.readable]),
            CBMutableCharacteristic(
                type: CBUUID(string: "2A50"), properties: [.read],
                value: Data([0x02, 0xFF, 0xFF, 0x00, 0x01, 0x00, 0x01]), permissions: [.readable]),
        ]

        batteryLevel = CBMutableCharacteristic(
            type: CBUUID(string: "2A19"), properties: [.read, .notify], value: nil, permissions: [.readable])
        let battery = CBMutableService(type: Self.sig("180F"), primary: true)
        battery.characteristics = [batteryLevel]

        return [gatt, hid, device, battery]
    }

    private func addNextService() {
        guard !servicesToAdd.isEmpty else {
            published = true
            advertise()
            return
        }
        manager.add(servicesToAdd.removeFirst())
    }

    private func advertise() {
        guard published, !manager.isAdvertising else { return }
        manager.startAdvertising([
            CBAdvertisementDataLocalNameKey: localName,
            CBAdvertisementDataServiceUUIDsKey: [CBUUID(string: "1812")],
        ])
    }

    // MARK: CBPeripheralManagerDelegate

    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        log("bluetooth state \(peripheral.state.rawValue) auth \(CBManager.authorization.rawValue)")
        switch peripheral.state {
        case .poweredOn:
            state = "powered on"
            peripheral.removeAllServices()
            generation += 1
            centrals.removeAll()
            subscriptions.removeAll()
            peerGenerations.removeAll()
            pressedButtons.removeAll()
            inputs = [:]
            published = false
            servicesToAdd = buildServices()
            addNextService()
        case .unauthorized:
            published = false
            generation += 1
            centrals.removeAll()
            subscriptions.removeAll()
            peerGenerations.removeAll()
            pressedButtons.removeAll()
            state = "bluetooth not allowed (System Settings > Privacy & Security > Bluetooth)"
        case .poweredOff:
            published = false
            generation += 1
            centrals.removeAll()
            subscriptions.removeAll()
            peerGenerations.removeAll()
            pressedButtons.removeAll()
            state = "bluetooth off"
        default:
            published = false
            generation += 1
            centrals.removeAll()
            subscriptions.removeAll()
            peerGenerations.removeAll()
            pressedButtons.removeAll()
            state = "bluetooth unavailable (\(peripheral.state.rawValue))"
        }
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didAdd service: CBService, error: Error?) {
        if let error {
            state = "failed to add \(service.uuid): \(error.localizedDescription)"
            log(state)
            return
        }
        log("added service \(service.uuid)")
        addNextService()
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        if let error, (error as? CBError)?.code != .alreadyAdvertising {
            state = "advertising failed: \(error.localizedDescription)"
        } else {
            state = "advertising as \(localName)"
        }
        log(state)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveRead request: CBATTRequest) {
        let value: Data
        switch request.characteristic.uuid {
        case CBUUID(string: "2A4E"): value = Data([0x01])
        case CBUUID(string: "2A19"): value = Data([100])
        case CBUUID(string: "2A4D"): value = Data(count: reportLength(request.characteristic))
        default:
            peripheral.respond(to: request, withResult: .attributeNotFound)
            return
        }
        guard request.offset <= value.count else {
            peripheral.respond(to: request, withResult: .invalidOffset)
            return
        }
        request.value = value.subdata(in: request.offset..<value.count)
        peripheral.respond(to: request, withResult: .success)
    }

    func peripheralManager(_ peripheral: CBPeripheralManager, didReceiveWrite requests: [CBATTRequest]) {
        for request in requests {
            remember(request.central)
            if request.characteristic.uuid == controlPoint.uuid {
                log("control point write \(request.value.map { [UInt8]($0) } ?? []) from \(request.central.identifier)")
            }
        }
        if let first = requests.first {
            peripheral.respond(to: first, withResult: .success)
        }
    }

    func peripheralManager(
        _ peripheral: CBPeripheralManager, central: CBCentral, didSubscribeTo characteristic: CBCharacteristic
    ) {
        remember(central)
        let inserted = subscriptions[central.identifier, default: []].insert(ObjectIdentifier(characteristic)).inserted
        log("subscribe \(characteristic.uuid) \(describe(characteristic)) from \(central.identifier)")
        if inserted && inputs.values.contains(where: { $0 === characteristic }) {
            if inputs[.relativeMouse] === characteristic || peerGenerations[central.identifier] == nil {
                renew(central.identifier)
            }
            hostsChanged()
        }
    }

    func peripheralManager(
        _ peripheral: CBPeripheralManager, central: CBCentral, didUnsubscribeFrom characteristic: CBCharacteristic
    ) {
        let removed = subscriptions[central.identifier]?.remove(ObjectIdentifier(characteristic))
        log("unsubscribe \(characteristic.uuid) \(describe(characteristic)) from \(central.identifier)")
        if removed != nil && inputs.values.contains(where: { $0 === characteristic }) {
            if inputs[.relativeMouse] === characteristic { renew(central.identifier) }
            hostsChanged()
        }
    }

    // MARK: Helpers

    /// Keeps advertising while phones are connected so more can pair.
    private func hostsChanged() {
        let count = hostsWithInput.count
        state = count == 0 ? "advertising as \(localName)" : "\(count) connected, advertising as \(localName)"
        advertise()
        onHostsChanged?()
    }

    private func remember(_ central: CBCentral) {
        centrals[central.identifier] = central
    }

    private func renew(_ host: UUID) {
        generation += 1
        peerGenerations[host] = generation
        pressedButtons.remove(host)
    }

    private func reportLength(_ characteristic: CBCharacteristic) -> Int {
        if characteristic === keyboardOutput { return 1 }
        if let id = inputs.first(where: { $0.value === characteristic })?.key { return Self.length(id) }
        return 0
    }

    private static func length(_ id: ReportID) -> Int {
        switch id {
        case .keyboard: 8
        case .absolutePointer: 5
        case .relativeMouse: 4
        case .consumer: 2
        }
    }

    private func describe(_ characteristic: CBCharacteristic) -> String {
        if let id = inputs.first(where: { $0.value === characteristic })?.key { return "(\(id))" }
        return ""
    }
}
