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
        configuration.userContentController.addScriptMessageHandler(storage, contentWorld: .page, name: "colonySave")
        do {
            if let save = try storage.read() {
                let literal = String(decoding: try JSONEncoder().encode(save), as: UTF8.self)
                configuration.userContentController.addUserScript(
                    WKUserScript(
                        source: "window.colonyNativeSave = " + literal + ";",
                        injectionTime: .atDocumentStart,
                        forMainFrameOnly: true
                    )
                )
            }
        } catch {
            // A read failure must never start a fresh world over the existing file.
            let label = UILabel()
            label.numberOfLines = 0
            label.textAlignment = .center
            label.text = storage.benchmark != nil
                ? "Не удалось открыть тестовый мир. Проверьте выбранное сохранение и архив."
                : "Не удалось прочитать сохранение. Файл оставлен без изменений. Попробуйте перезапустить игру."
            view = label
            return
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

private final class SaveStorage: NSObject, WKScriptMessageHandlerWithReply {
    private let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("AmberHollow", isDirectory: true)
    // Both Xcode runs have their own save slots, even when the test
    // fixture is missing. Never fall back to writing the normal expedition.
    let benchmark: String? = {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-AmberBenchmarkCity") { return "benchmark-city" }
        if arguments.contains("-AmberBenchmark100") { return "benchmark-100" }
        return nil
    }()
    private var file: URL { directory.appendingPathComponent((benchmark ?? "colony") + ".json") }

    func read() throws -> String? {
        do {
            return try String(contentsOf: file, encoding: .utf8)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            guard let benchmark = benchmark else { return nil }
            guard let fixture = Bundle.main.url(forResource: benchmark, withExtension: "json", subdirectory: "Web") else {
                throw error
            }
            return try String(contentsOf: fixture, encoding: .utf8)
        }
    }

    // Keep the previous file intact on rejection. Only an atomic write to
    // Application Support counts as a successful save in the native shell.
    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.isFileURL == true,
              let body = message.body as? String, let data = body.data(using: .utf8) else {
            replyHandler(nil, "Invalid local save message")
            return
        }
        guard data.count <= 16 * 1024 * 1024 else {
            replyHandler(nil, "Save exceeds 16 MiB")
            return
        }
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
            replyHandler(true, nil)
        } catch {
            NSLog("Amber Hollow could not save the expedition: %@", error.localizedDescription)
            replyHandler(nil, "Save write failed")
        }
    }
}
