internal import NitroModules
internal import NitroUIRenderer
internal import UIKit

final class HybridNativeChart: HybridNativeChartSpec {
  typealias AllowedChildrenType = Never

  let view = ChartDrawing(frame: .zero)
  let layoutNode = LayoutNode()
  var parentReference: (any HybridViewSpec)?
  var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

  override init() throws {
    try super.init()
    view.isAccessibilityElement = true
    view.accessibilityTraits = .image
  }

  var lines: [ChartLine] = [] {
    didSet {
      view.lines = lines.map { line in
        ChartDrawing.Line(color: (try? UIColor(rgba: line.color)) ?? .label, points: line.points, fill: line.fill)
      }
    }
  }
  var rules: [ChartRule] = [] {
    didSet {
      view.rules = rules.map { rule in
        ChartDrawing.Rule(color: (try? UIColor(rgba: rule.color)) ?? .separator, y: rule.y, dashed: rule.dashed)
      }
    }
  }
  var lineWidth: Double = 1.75 { didSet { view.lineWidth = lineWidth } }
  var label = "" { didSet { view.accessibilityLabel = label } }
  var cursorColor: Double = 0x8080_80ff { didSet { view.cursorColor = (try? UIColor(rgba: cursorColor)) ?? .gray } }
  var onScrub: (any Callback<Double?, Void>)? {
    didSet {
      let callback = onScrub
      view.scrubbed = callback.map { callback in { try? callback.callSync($0) } }
    }
  }
}

final class ChartDrawing: UIView {
  struct Line { var color: UIColor; var points: [Double]; var fill: Double }
  struct Rule { var color: UIColor; var y: Double; var dashed: Bool }

  var lines: [Line] = [] { didSet { setNeedsDisplay() } }
  var rules: [Rule] = [] { didSet { setNeedsDisplay() } }
  var lineWidth: Double = 1.75 { didSet { setNeedsDisplay() } }

  var cursorColor: UIColor = .gray
  var scrubbed: ((Double?) -> Void)? { didSet { hold.isEnabled = scrubbed != nil } }
  private let cursor = UIView()
  private lazy var hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))

  /// A hold, not a drag, so a finger that only passes over the chart still scrolls the page.
  @objc private func held(_ gesture: UILongPressGestureRecognizer) {
    switch gesture.state {
    case .began, .changed:
      guard bounds.width > 0 else { return }
      let x = min(max(gesture.location(in: self).x, 0), bounds.width)
      cursor.backgroundColor = cursorColor
      cursor.frame = CGRect(x: min(x, bounds.width - 1), y: 0, width: 1, height: bounds.height)
      cursor.isHidden = false
      scrubbed?(Double(x / bounds.width))
    default:
      cursor.isHidden = true
      scrubbed?(nil)
    }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    contentMode = .redraw
    cursor.isHidden = true
    cursor.isUserInteractionEnabled = false
    addSubview(cursor)
    hold.minimumPressDuration = 0.15
    hold.isEnabled = false
    addGestureRecognizer(hold)
  }

  required init?(coder: NSCoder) { return nil }

  private func place(_ x: Double, _ y: Double) -> CGPoint {
    // Half a line of room, so a flat line at 0 or 1 is not cut off.
    let inset = lineWidth / 2 + 0.5
    let height = bounds.height - inset * 2
    return CGPoint(x: x * bounds.width, y: inset + (1 - min(max(y, 0), 1)) * height)
  }

  override func draw(_ rect: CGRect) {
    guard let context = UIGraphicsGetCurrentContext(), bounds.width > 0, bounds.height > 0 else { return }
    for rule in rules where rule.y.isFinite {
      let y = place(0, rule.y).y
      context.saveGState()
      context.setStrokeColor(rule.color.cgColor)
      context.setLineWidth(1 / max(traitCollection.displayScale, 1))
      if rule.dashed {
        context.setLineWidth(1)
        context.setLineDash(phase: 0, lengths: [4, 4])
      }
      context.move(to: CGPoint(x: 0, y: y))
      context.addLine(to: CGPoint(x: bounds.width, y: y))
      context.strokePath()
      context.restoreGState()
    }
    for line in lines {
      for run in runs(line.points) { draw(run, of: line, in: context) }
    }
  }

  private func runs(_ values: [Double]) -> [[CGPoint]] {
    var result: [[CGPoint]] = []
    var current: [CGPoint] = []
    for index in stride(from: 0, to: values.count - 1, by: 2) {
      if values[index].isFinite && values[index + 1].isFinite {
        current.append(place(values[index], values[index + 1]))
      } else if !current.isEmpty {
        result.append(current)
        current = []
      }
    }
    if !current.isEmpty { result.append(current) }
    return result
  }

  private func draw(_ points: [CGPoint], of line: Line, in context: CGContext) {
    guard let first = points.first, let last = points.last else { return }
    if points.count == 1 {
      line.color.setFill()
      context.fillEllipse(in: CGRect(x: first.x - lineWidth, y: first.y - lineWidth, width: lineWidth * 2, height: lineWidth * 2))
      return
    }
    let path = UIBezierPath()
    path.move(to: first)
    for point in points.dropFirst() { path.addLine(to: point) }

    if line.fill > 0, let area = path.copy() as? UIBezierPath,
       let gradient = CGGradient(
         colorsSpace: CGColorSpaceCreateDeviceRGB(),
         colors: [line.color.withAlphaComponent(line.fill).cgColor, line.color.withAlphaComponent(0).cgColor] as CFArray,
         locations: [0, 1]) {
      area.addLine(to: CGPoint(x: last.x, y: bounds.height))
      area.addLine(to: CGPoint(x: first.x, y: bounds.height))
      area.close()
      context.saveGState()
      area.addClip()
      let top = points.map(\.y).min() ?? 0
      context.drawLinearGradient(gradient, start: CGPoint(x: 0, y: top), end: CGPoint(x: 0, y: bounds.height), options: [])
      context.restoreGState()
    }
    path.lineWidth = lineWidth
    path.lineJoinStyle = .round
    path.lineCapStyle = .round
    line.color.setStroke()
    path.stroke()
  }
}
