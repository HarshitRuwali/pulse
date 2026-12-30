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
  var revealed = false { didSet { editor.isRevealed = revealed } }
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

/// Owns the real text. A secret field that is not revealed only ever displays dots.
final class FieldEditor: NSObject, UITextFieldDelegate {
  weak var field: UITextField?
  var onChange: ((String) -> Void)?
  var onSubmit: (() -> Void)?
  var isSecret = false { didSet { display() } }
  var isRevealed = false { didSet { display() } }
  private var value = ""

  override init() {
    super.init()
    // iOS photographs the screen for the app switcher right after this.
    NotificationCenter.default.addObserver(
      self, selector: #selector(leaveScreen), name: UIApplication.didEnterBackgroundNotification, object: nil)
  }
  @objc private func leaveScreen() {
    guard isSecret else { return }
    isRevealed = false
    // An animation started now would never finish.
    UIView.performWithoutAnimation { _ = field?.resignFirstResponder() }
  }

  func setText(_ text: String) {
    value = text
    display()
  }

  private var isMasked: Bool { isSecret && !isRevealed }

  /// `caret` is a UTF-16 offset. Without one the caret stays where it is.
  private func display(caret: Int? = nil) {
    guard let field else { return }
    let isHidden = isMasked && !value.isEmpty
    // While editing there is one dot for each UTF-16 unit, so positions in the dots are
    // positions in the text. Otherwise the number of dots says nothing about its length.
    let text = isHidden ? String(repeating: "\u{2022}", count: field.isEditing ? value.utf16.count : 12) : value
    let place = caret ?? field.selectedTextRange.map { field.offset(from: field.beginningOfDocument, to: $0.end) }
    field.text = text
    field.accessibilityValue = isHidden ? "Hidden" : nil
    if field.isEditing, let place, let position = field.position(from: field.beginningOfDocument, offset: min(place, text.utf16.count)) {
      field.selectedTextRange = field.textRange(from: position, to: position)
    }
  }

  /// Applies an edit of the dots to the real text.
  func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
    guard isMasked else { return true }
    let old = value as NSString
    guard range.location != NSNotFound, NSMaxRange(range) <= old.length else { return false }
    let entered = string.components(separatedBy: .newlines).joined()
    value = old.replacingCharacters(in: range, with: entered)
    display(caret: range.location + entered.utf16.count)
    onChange?(value)
    return false
  }

  @objc func changed(_ sender: UITextField) {
    // Every edit of the dots goes through the method above. One that did not must not
    // turn the dots into the value.
    if isMasked { display(); return }
    value = sender.text ?? ""
    onChange?(value)
  }

  // The dots shown until now had another length, so the old place means nothing.
  func textFieldDidBeginEditing(_ textField: UITextField) { display(caret: isMasked ? value.utf16.count : nil) }
  func textFieldDidEndEditing(_ textField: UITextField) { display() }
  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    textField.resignFirstResponder()
    onSubmit?()
    return true
  }
}
