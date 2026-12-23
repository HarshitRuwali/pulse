internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class TouchableView: UIView {
  var activate: (() -> Void)?

  override func accessibilityActivate() -> Bool {
    guard let activate, !accessibilityTraits.contains(.notEnabled) else { return false }
    activate()
    return true
  }
}

final class HybridNativeTouchable: HybridNativeTouchableSpec {
  typealias AllowedChildrenType = any View

  let view = TouchableView(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  var label = "" { didSet { view.accessibilityLabel = label } }
  var hint: String? { didSet { view.accessibilityHint = hint } }
  var role: TouchableRole = .button { didSet { updateTraits() } }
  var isSelected = false { didSet { updateTraits() } }
  var isEnabled = true { didSet { updateTraits() } }
  var onActivate: (any Callback<(), Void>)? {
    didSet {
      let callback = onActivate
      view.activate = callback.map { callback in { try? callback.callSync(()) } }
    }
  }

  override init() throws {
    try super.init()
    updateTraits()
  }

  private func updateTraits() {
    var traits: UIAccessibilityTraits = []
    switch role {
    case .button: traits.insert(.button)
    case .header: traits.insert(.header)
    case .image: traits.insert(.image)
    case .none: break
    }
    if isSelected { traits.insert(.selected) }
    if !isEnabled { traits.insert(.notEnabled) }
    view.accessibilityTraits = traits
    view.isAccessibilityElement = role != .none
  }
}
