import UIKit
import WebKit

final class GameViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private let gameBackground = UIColor(red: 13.0 / 255, green: 33.0 / 255, blue: 27.0 / 255, alpha: 1)

    private var webView: WKWebView { view as! WKWebView }

    override var prefersStatusBarHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .bottom }

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(GameAssets(), forURLScheme: GameAssets.scheme)
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addScriptMessageHandler(
            ClipboardHandler(), contentWorld: .page, name: "fengjingCopy"
        )
        configuration.userContentController.addScriptMessageHandler(
            SettlementShareHandler(presenter: self), contentWorld: .page, name: "fengjingShareSettlement"
        )

        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = gameBackground
        webView.underPageBackgroundColor = gameBackground
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.bounces = false
        #if DEBUG
        webView.isInspectable = true
        #endif
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        loadGame()
    }

    private func loadGame() {
        webView.load(URLRequest(url: GameAssets.entryURL))
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let allowed = navigationAction.request.url.map(GameAssets.contains) == true
            && navigationAction.targetFrame?.isMainFrame == true
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let allowed = origin.protocol == GameAssets.scheme && origin.host == GameAssets.host
            && frame.isMainFrame && type == .microphone
        decisionHandler(allowed ? .prompt : .deny)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
                 withError error: Error) {
        showLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showLoadError(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        loadGame()
    }

    private func showLoadError(_ error: Error) {
        guard (error as? URLError)?.code != .cancelled, presentedViewController == nil else { return }

        let alert = UIAlertController(title: "无法加载游戏", message: "请重试。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "重试", style: .default) { [weak self] _ in
            self?.loadGame()
        })
        present(alert, animated: true)
    }
}

private final class ClipboardHandler: NSObject, WKScriptMessageHandlerWithReply {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, GameAssets.contains(url),
              let text = message.body as? String else {
            replyHandler(false, nil)
            return
        }

        UIPasteboard.general.string = text
        replyHandler(true, nil)
    }
}

private final class SettlementShareHandler: NSObject, WKScriptMessageHandlerWithReply {
    private weak var presenter: UIViewController?

    init(presenter: UIViewController) {
        self.presenter = presenter
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, GameAssets.contains(url),
              let base64 = message.body as? String, base64.utf8.count <= 1_000_000,
              let data = Data(base64Encoded: base64), let image = UIImage(data: data),
              let presenter, presenter.presentedViewController == nil, presenter.view.window != nil else {
            replyHandler(false, nil)
            return
        }

        let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = presenter.view
            let bounds = presenter.view.bounds
            popover.sourceRect = CGRect(x: bounds.midX, y: bounds.midY, width: 1, height: 1)
            popover.permittedArrowDirections = []
        }
        presenter.present(sheet, animated: true) {
            replyHandler(true, nil)
        }
    }
}
