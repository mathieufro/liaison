// SPDX-License-Identifier: FSL-1.1-ALv2
import UIKit

extension DeviceDetails {
    /// This device: the app and core versions, the iOS version, the model name, the server.
    @MainActor
    static func current(serverHost: String) -> DeviceDetails {
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
        return DeviceDetails(
            appVersion: AppVersion.current, coreVersion: CoreVersion.current,
            osVersion: UIDevice.current.systemVersion, deviceModel: machine.isEmpty ? UIDevice.current.model : machine,
            serverHost: serverHost)
    }
}
