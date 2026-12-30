// Build the opaque iOS app icon from the canonical brand master. Run from the repository root.
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let master = URL(fileURLWithPath: "assets/branding/nerdsshell/production/app-dark-master.png")
let appIcon = URL(fileURLWithPath: "iPad/NerdSSHell/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon.png")
guard let source = CGImageSourceCreateWithURL(master as CFURL, nil),
      let logo = CGImageSourceCreateImageAtIndex(source, 0, nil),
      let canvas = CGContext(data: nil, width: 1024, height: 1024, bitsPerComponent: 8,
                             bytesPerRow: 4096, space: CGColorSpaceCreateDeviceRGB(),
                             bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else {
    throw CocoaError(.fileReadCorruptFile)
}
canvas.interpolationQuality = .high
canvas.setFillColor(red: 0.051, green: 0.090, blue: 0.135, alpha: 1)
canvas.fill(CGRect(x: 0, y: 0, width: 1024, height: 1024))
canvas.draw(logo, in: CGRect(x: 80, y: 80, width: 864, height: 864))
guard let image = canvas.makeImage(),
      let destination = CGImageDestinationCreateWithURL(appIcon as CFURL, UTType.png.identifier as CFString, 1, nil)
else { throw CocoaError(.fileWriteUnknown) }
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else { throw CocoaError(.fileWriteUnknown) }
