// Renders Forge's 1024×1024 app icon: a dark rounded square with a glowing anvil and a spark.
// Same family as the Aegis and Bastion icons (dark tile, one gradient mark, soft glow).
// Usage: swift scripts/make-icon.swift <output.png>   (scripts/make-icon.sh builds every format from it)
import AppKit

let size: CGFloat = 1024
let output = CommandLine.arguments.dropFirst().first ?? "icon.png"

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255,
            blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}
let space = CGColorSpace(name: CGColorSpace.sRGB)!
let ctx = CGContext(data: nil, width: Int(size), height: Int(size), bitsPerComponent: 8, bytesPerRow: 0,
                    space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
func linearGradient(_ colors: [CGColor], from: CGPoint, to: CGPoint) {
    let gradient = CGGradient(colorsSpace: space, colors: colors as CFArray, locations: nil)!
    ctx.drawLinearGradient(gradient, start: from, end: to, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
}
func P(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }

// MARK: Background — macOS icon grid: 824pt rounded square centred on 1024.
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let tilePath = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: color(0x000000, 0.45))
ctx.addPath(tilePath); ctx.setFillColor(color(0x0E1117)); ctx.fillPath()
ctx.restoreGState()

ctx.saveGState()
ctx.addPath(tilePath); ctx.clip()
linearGradient([color(0x221F2B), color(0x0B0A0E)], from: P(512, 924), to: P(512, 100))
// Ember glow where the hammer strikes.
let glow = CGGradient(colorsSpace: space, colors: [color(0xFF8A3D, 0.34), color(0xFF8A3D, 0)] as CFArray, locations: [0, 1])!
ctx.drawRadialGradient(glow, startCenter: P(540, 600), startRadius: 0, endCenter: P(540, 600), endRadius: 420, options: [])
ctx.restoreGState()

// Hairline highlight on the tile edge.
ctx.addPath(CGPath(roundedRect: tile.insetBy(dx: 1.5, dy: 1.5), cornerWidth: 184, cornerHeight: 184, transform: nil))
ctx.setStrokeColor(color(0xFFFFFF, 0.08)); ctx.setLineWidth(3); ctx.strokePath()

// MARK: Anvil (y grows upwards in CoreGraphics).
let anvil = CGMutablePath()
anvil.move(to: P(332, 560))                                                  // face, left end
anvil.addLine(to: P(790, 560))                                               // face
anvil.addQuadCurve(to: P(812, 538), control: P(812, 560))                    // heel corner
anvil.addLine(to: P(812, 500))
anvil.addCurve(to: P(640, 440), control1: P(760, 492), control2: P(680, 480)) // under the heel
anvil.addCurve(to: P(700, 318), control1: P(626, 380), control2: P(650, 336)) // waist to foot, right
anvil.addLine(to: P(730, 318))
anvil.addQuadCurve(to: P(750, 298), control: P(750, 318))
anvil.addLine(to: P(750, 268))
anvil.addQuadCurve(to: P(730, 248), control: P(750, 248))
anvil.addLine(to: P(330, 248))                                               // base
anvil.addQuadCurve(to: P(310, 268), control: P(310, 248))
anvil.addLine(to: P(310, 298))
anvil.addQuadCurve(to: P(330, 318), control: P(310, 318))
anvil.addLine(to: P(360, 318))
anvil.addCurve(to: P(420, 440), control1: P(410, 336), control2: P(434, 380)) // waist, left
anvil.addCurve(to: P(196, 548), control1: P(330, 452), control2: P(240, 490)) // underside of the horn
anvil.addQuadCurve(to: P(210, 560), control: P(192, 560))                    // horn tip
anvil.closeSubpath()

ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -10), blur: 34, color: color(0x000000, 0.6))
ctx.addPath(anvil); ctx.setFillColor(color(0x0F131B)); ctx.fillPath()
ctx.restoreGState()
ctx.saveGState()
ctx.addPath(anvil); ctx.clip()
linearGradient([color(0xFFD36B), color(0xFF8A3D), color(0xE0364F)], from: P(300, 580), to: P(700, 240))
// Lit top edge, as if heated from above.
linearGradient([color(0xFFFFFF, 0.38), color(0xFFFFFF, 0)], from: P(512, 562), to: P(512, 520))
ctx.restoreGState()

// MARK: Sparks: four-point stars above the face.
func spark(_ c: CGPoint, _ r: CGFloat, _ colors: [CGColor]) {
    let k = r * 0.2
    let p = CGMutablePath()
    p.move(to: P(c.x, c.y + r))
    p.addQuadCurve(to: P(c.x + r, c.y), control: P(c.x + k, c.y + k))
    p.addQuadCurve(to: P(c.x, c.y - r), control: P(c.x + k, c.y - k))
    p.addQuadCurve(to: P(c.x - r, c.y), control: P(c.x - k, c.y - k))
    p.addQuadCurve(to: P(c.x, c.y + r), control: P(c.x - k, c.y + k))
    p.closeSubpath()
    ctx.saveGState()
    ctx.setShadow(offset: .zero, blur: r * 0.5, color: color(0xFFB347, 0.75))
    ctx.addPath(p); ctx.setFillColor(colors[0]); ctx.fillPath()
    ctx.restoreGState()
    ctx.saveGState()
    ctx.addPath(p); ctx.clip()
    linearGradient(colors, from: P(c.x, c.y + r), to: P(c.x, c.y - r))
    ctx.restoreGState()
}
spark(P(560, 722), 118, [color(0xFFFFFF), color(0xFFE08A)])
spark(P(730, 660), 46, [color(0xFFF1C2), color(0xFFB347)])
spark(P(400, 668), 34, [color(0xFFF1C2), color(0xFFB347)])

let image = ctx.makeImage()!
let rep = NSBitmapImageRep(cgImage: image)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: output))
print("wrote \(output)")
