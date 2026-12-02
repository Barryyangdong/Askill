// 本机图片文字识别（macOS Vision），给人物交割/持仓图片加工流程用。
//
// 用法：
//   mentor_ocr ocr <清单文件> <缓存目录>
//       清单每行「sha256<TAB>图片路径」。结果写 <缓存目录>/<sha>.json，已存在就跳过（可断点续跑、跨人物复用）。
//       每张图输出 {sha, width, height, engine, lines:[{text, conf, box:[x,y,w,h]}]}，
//       box 为归一化坐标，原点在左上角（已从 Vision 的左下原点翻转）。
//   mentor_ocr crop <图片> <输出png> <x> <y> <w> <h> [放大倍数]
//       按归一化坐标（左上原点）裁一块存成 PNG，供人工看单行。
//
// 只读图片，不联网。识别语言 zh-Hans + en-US，accurate 级别，关闭语言纠错（数字不被「纠正」）。
import AppKit
import Foundation
import Vision

func loadCG(_ path: String) -> CGImage? {
    guard let img = NSImage(contentsOfFile: path) else { return nil }
    var rect = CGRect(origin: .zero, size: img.size)
    return img.cgImage(forProposedRect: &rect, context: nil, hints: nil)
}

func recognize(_ cg: CGImage) throws -> [[String: Any]] {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.recognitionLanguages = ["zh-Hans", "en-US"]
    req.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: cg, options: [:]).perform([req])
    var out: [[String: Any]] = []
    for obs in req.results ?? [] {
        guard let top = obs.topCandidates(1).first else { continue }
        let b = obs.boundingBox
        out.append([
            "text": top.string,
            "conf": Double(top.confidence),
            "box": [b.minX, 1.0 - b.maxY, b.width, b.height].map { (Double($0) * 10000).rounded() / 10000 },
        ])
    }
    return out
}

func runOCR(list: String, cache: String) -> Int32 {
    let fm = FileManager.default
    try? fm.createDirectory(atPath: cache, withIntermediateDirectories: true)
    guard let content = try? String(contentsOfFile: list, encoding: .utf8) else {
        FileHandle.standardError.write("读不到清单 \(list)\n".data(using: .utf8)!)
        return 2
    }
    var done = 0, skipped = 0, failed = 0
    for line in content.split(separator: "\n") {
        let parts = line.split(separator: "\t", maxSplits: 1).map(String.init)
        if parts.count != 2 { continue }
        let (sha, path) = (parts[0], parts[1])
        let target = "\(cache)/\(sha).json"
        if fm.fileExists(atPath: target) { skipped += 1; continue }
        autoreleasepool {
            var rec: [String: Any] = ["sha": sha, "engine": "apple-vision-accurate-zh-Hans-en-US"]
            if let cg = loadCG(path) {
                rec["width"] = cg.width
                rec["height"] = cg.height
                do { rec["lines"] = try recognize(cg) } catch { rec["error"] = "\(error)"; failed += 1 }
            } else {
                rec["error"] = "无法解码图片"
                failed += 1
            }
            if let data = try? JSONSerialization.data(withJSONObject: rec, options: [.sortedKeys]) {
                try? data.write(to: URL(fileURLWithPath: target + ".tmp"))
                try? fm.moveItem(atPath: target + ".tmp", toPath: target)
            }
            done += 1
            if done % 50 == 0 { print("ocr \(done)") ; fflush(stdout) }
        }
    }
    print("ocr done=\(done) skipped=\(skipped) failed=\(failed)")
    return 0
}

func runCrop(_ a: [String]) -> Int32 {
    guard a.count >= 6, let cg = loadCG(a[0]),
          let x = Double(a[2]), let y = Double(a[3]), let w = Double(a[4]), let h = Double(a[5]) else {
        FileHandle.standardError.write("参数不对或读不到图片\n".data(using: .utf8)!)
        return 2
    }
    let scale = a.count > 6 ? (Double(a[6]) ?? 1) : 1
    let W = Double(cg.width), H = Double(cg.height)
    let rect = CGRect(x: max(0, x * W), y: max(0, y * H), width: min(W, w * W), height: min(H, h * H)).integral
    guard let part = cg.cropping(to: rect) else { return 3 }
    let outW = Int(Double(part.width) * scale), outH = Int(Double(part.height) * scale)
    guard let ctx = CGContext(data: nil, width: outW, height: outH, bitsPerComponent: 8, bytesPerRow: 0,
                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 3 }
    ctx.interpolationQuality = .high
    ctx.draw(part, in: CGRect(x: 0, y: 0, width: outW, height: outH))
    guard let scaled = ctx.makeImage() else { return 3 }
    let rep = NSBitmapImageRep(cgImage: scaled)
    guard let png = rep.representation(using: .png, properties: [:]) else { return 3 }
    do { try png.write(to: URL(fileURLWithPath: a[1])) } catch { return 3 }
    return 0
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "ocr" where args.count == 3: exit(runOCR(list: args[1], cache: args[2]))
case "crop": exit(runCrop(Array(args.dropFirst())))
default:
    print("用法: mentor_ocr ocr <清单> <缓存目录> | mentor_ocr crop <图片> <输出png> x y w h [放大]")
    exit(2)
}
