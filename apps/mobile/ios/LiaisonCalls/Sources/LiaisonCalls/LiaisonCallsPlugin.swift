#if os(iOS)
import Capacitor
import Foundation

/// SPIKE: the `liaison-calls` Capacitor plugin (JS name `LiaisonCalls`). The work
/// is in CallsManager, which starts at app launch (PushKit must be registered
/// before any scene exists); the plugin only exposes it to the web layer.
@objc(LiaisonCallsPlugin)
public class LiaisonCallsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LiaisonCallsPlugin"
    public let jsName = "LiaisonCalls"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise)
    ]

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(CallsManager.shared.status) }
    }

    @objc func configure(_ call: CAPPluginCall) {
        guard let url = call.getString("scratchUrl") else { call.reject("scratchUrl required"); return }
        DispatchQueue.main.async {
            CallsManager.shared.setScratch(url)
            call.resolve(CallsManager.shared.status)
        }
    }
}
#endif
