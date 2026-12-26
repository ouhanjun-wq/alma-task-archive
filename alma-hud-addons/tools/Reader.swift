import Cocoa
import WebKit
final class Reader: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    var panel: NSWindow!
    var address: URL!
    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let line=readLine(),let url=URL(string:line),url.host=="127.0.0.1",url.scheme=="http",url.path=="/hudchat/index.html" else {NSApp.terminate(nil);return}
        address=url
        let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let view=WKWebView(frame:.zero,configuration:config)
        view.navigationDelegate=self
        panel=NSWindow(contentRect:NSRect(x:0,y:0,width:440,height:590),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
        panel.isReleasedWhenClosed=false
        panel.title="会话簿"
        panel.level = .floating
        panel.contentView=view
        panel.center()
        view.load(URLRequest(url:url))
        panel.orderFront(nil)
        DispatchQueue.global().async {
            while readLine() != nil {}
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        decisionHandler(action.request.url == address ? .allow : .cancel)
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool { true }
}
let reader=Reader()
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.delegate=reader
NSApplication.shared.run()
