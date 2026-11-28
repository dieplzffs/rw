import UIKit
import WebKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class ColonySceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = ColonyViewController()
        window.overrideUserInterfaceStyle = .dark
        window.makeKeyAndVisible()
        self.window = window
    }
}

private final class ColonyViewController: UIViewController, WKNavigationDelegate {
    private let storage = SaveStorage()

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func loadView() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.userContentController.add(storage, name: "colonySave")
        if let save = storage.read(),
           let literal = try? JSONEncoder().encode(save),
           let script = String(data: literal, encoding: .utf8) {
            configuration.userContentController.addUserScript(
                WKUserScript(
                    source: "window.colonyNativeSave = " + script + ";",
                    injectionTime: .atDocumentStart,
                    forMainFrameOnly: true
                )
            )
        }
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 0.09, green: 0.11, blue: 0.10, alpha: 1)
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.navigationDelegate = self
        view = web
        guard let index = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Web") else {
            let label = UILabel()
            label.text = "Не удалось открыть карту долины"
            label.textAlignment = .center
            label.backgroundColor = web.backgroundColor
            view = label
            return
        }
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard navigationAction.request.url?.isFileURL == true else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }
}

private final class SaveStorage: NSObject, WKScriptMessageHandler {
    private let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("AmberHollow", isDirectory: true)
    private var file: URL { directory.appendingPathComponent("colony.json") }

    func read() -> String? { try? String(contentsOf: file, encoding: .utf8) }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let body = message.body as? String,
              let data = body.data(using: .utf8), data.count <= 1_000_000 else { return }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        } catch {
            NSLog("Amber Hollow could not save the expedition: %@", error.localizedDescription)
        }
    }
}
