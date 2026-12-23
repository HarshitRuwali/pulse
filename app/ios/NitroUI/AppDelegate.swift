import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import UIKit

@main
final class AppDelegate: NitroUIAppDelegate {
  override var runtimeModules: [RuntimeModule] {
    return .app + .installed
  }

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    // Answers from Grafana and Proxmox, and the tokens sent with them, stay off the disk.
    URLCache.shared.removeAllCachedResponses()
    URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0)
    registerDevLoader()
    AlertWatch.shared.start()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  /// Other keyboards could read a token as it is typed or pasted.
  func application(
    _ application: UIApplication, shouldAllowExtensionPointIdentifier point: UIApplication.ExtensionPointIdentifier
  ) -> Bool {
    return point != .keyboard
  }
}
