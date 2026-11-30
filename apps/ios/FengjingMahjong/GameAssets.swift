import UniformTypeIdentifiers
import WebKit

final class GameAssets: NSObject, WKURLSchemeHandler {
    static let scheme = "fengjing"
    static let host = "app"
    static let entryURL = URL(string: "\(scheme)://\(host)/index.html")!

    // Foundation can drop /private from existing paths on a device. Normalize both paths before comparing them.
    private let root = Bundle.main.resourceURL!
        .appendingPathComponent("dist", isDirectory: true)
        .standardizedFileURL

    static func contains(_ url: URL) -> Bool {
        url.scheme == scheme && url.host == host && url.port == nil
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, Self.contains(url), task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }

        let file = root.appendingPathComponent(String(url.path.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }

        let fileExtension = file.pathExtension
        let mimeType = fileExtension == "js"
            ? "text/javascript"
            : UTType(filenameExtension: fileExtension)?.preferredMIMEType ?? "application/octet-stream"
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": mimeType,
            "Content-Length": String(data.count),
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store"
        ])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
