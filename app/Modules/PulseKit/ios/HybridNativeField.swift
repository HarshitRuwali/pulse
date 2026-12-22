internal import NitroLayout
internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridNativeField: HybridNativeFieldSpec {
  typealias AllowedChildrenType = Never

  let view = UITextField(frame: .zero)
  let layoutNode: LayoutNode
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  private let editor = FieldEditor()

  override init() throws {
    let field = view
    layoutNode = LayoutNode(measure: { width, widthMode, height, heightMode in
      let size = field.sizeThatFits(.zero)
      return NLSize(
        width: widthMode == NLMeasureUndefined ? Float(size.width) : width,
        height: heightMode == NLMeasureExactly ? height : Float(size.height))
    })
    try super.init()
    view.autocorrectionType = .no
    view.autocapitalizationType = .none
    view.spellCheckingType = .no
    view.smartQuotesType = .no
    view.smartDashesType = .no
    view.smartInsertDeleteType = .no
    if #available(iOS 17.0, *) { view.inlinePredictionType = .no }
    view.delegate = editor
    view.addTarget(editor, action: #selector(FieldEditor.changed(_:)), for: .editingChanged)
    editor.field = view
  }

  var label = "" { didSet { view.accessibilityLabel = label } }
  var placeholder = "" { didSet { updatePlaceholder() } }
  var secret = false { didSet { editor.isSecret = secret } }
  var keyboard: FieldKeyboard = .text { didSet { view.keyboardType = keyboard == .url ? .URL : .asciiCapable } }
  var returnKey: FieldReturnKey = .done {
    didSet {
      switch returnKey {
      case .next: view.returnKeyType = .next
      case .go: view.returnKeyType = .go
      case .done: view.returnKeyType = .done
      case .search: view.returnKeyType = .search
      }
    }
  }
  var fontSize: Double = 15 {
    didSet {
      view.font = .systemFont(ofSize: fontSize)
      layoutNode.markDirty()
    }
  }
  var textColor: Double = 0x0000_00ff { didSet { view.textColor = try? UIColor(rgba: textColor) } }
  var placeholderColor: Double = 0x0000_0080 { didSet { updatePlaceholder() } }
  var onChange: (any Callback<String, Void>)? {
    didSet {
      let callback = onChange
      editor.onChange = { try? callback?.callSync($0) }
    }
  }
  var onSubmit: (any Callback<(), Void>)? {
    didSet {
      let callback = onSubmit
      editor.onSubmit = { try? callback?.callSync(()) }
    }
  }

  private func updatePlaceholder() {
    let color = (try? UIColor(rgba: placeholderColor)) ?? .placeholderText
    view.attributedPlaceholder = NSAttributedString(string: placeholder, attributes: [.foregroundColor: color])
  }

  func setText(text: String) throws { editor.setText(text) }
  func focus() throws { view.becomeFirstResponder() }
  func blur() throws { view.resignFirstResponder() }
}

/// Owns the real text. Outside editing, a secret field displays dots instead.
final class FieldEditor: NSObject, UITextFieldDelegate {
  weak var field: UITextField?
  var onChange: ((String) -> Void)?
  var onSubmit: (() -> Void)?
  var isSecret = false { didSet { display() } }
  private var value = ""

  override init() {
    super.init()
    // iOS photographs the screen for the app switcher right after this.
    NotificationCenter.default.addObserver(
      self, selector: #selector(leaveScreen), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }
  @objc private func leaveScreen() {
    if isSecret { field?.resignFirstResponder() }
  }

  func setText(_ text: String) {
    value = text
    display()
  }

  private func display() {
    guard let field else { return }
    let isMasked = isSecret && !field.isEditing && !value.isEmpty
    field.text = isMasked ? String(repeating: "\u{2022}", count: 12) : value
    field.accessibilityValue = isMasked ? "Hidden" : nil
  }

  @objc func changed(_ sender: UITextField) {
    value = sender.text ?? ""
    onChange?(value)
  }

  func textFieldDidBeginEditing(_ textField: UITextField) { display() }
  func textFieldDidEndEditing(_ textField: UITextField) { display() }
  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    textField.resignFirstResponder()
    onSubmit?()
    return true
  }
}
