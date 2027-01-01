import Foundation

public enum PageScripts {
    public static let ensureViewport = """
    if (!document.querySelector('meta[name=viewport]')) {
      var meta = document.createElement('meta');
      meta.name = 'viewport';
      meta.content = 'width=device-width, initial-scale=1';
      document.head.appendChild(meta);
    }
    """
}

public struct DrawingPage: Equatable, Sendable {
    public static let scheme = "himawari-drawing"
    public static let messages = "drawing"

    public static let policy = [
        "default-src 'none'",
        "script-src 'unsafe-inline' 'unsafe-eval' data: blob:",
        "style-src 'unsafe-inline' data: blob:",
        "img-src data: blob:",
        "font-src data: blob:",
        "media-src data: blob:",
        "connect-src data: blob:",
        "worker-src data: blob:",
        "frame-src data: blob:",
        "form-action 'none'",
        "base-uri 'none'",
    ].joined(separator: "; ")

    public static let blockedLoads = """
    [
      {"trigger": {"url-filter": "^http"}, "action": {"type": "block"}},
      {"trigger": {"url-filter": "^ws"}, "action": {"type": "block"}},
      {"trigger": {"url-filter": "^ftp"}, "action": {"type": "block"}}
    ]
    """

    public static let closeOtherWaysOut = """
    for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) {
      try { Object.defineProperty(window, name, { value: undefined }); } catch {}
    }
    """

    public static let tellHeight = """
    (() => {
      const root = document.documentElement;
      const tell = () => {
        const frame = window.innerHeight;
        const whole = root.scrollHeight;
        const content = whole > frame ? whole : Math.ceil(root.getBoundingClientRect().height);
        window.webkit.messageHandlers.\(messages).postMessage({ content, frame, width: window.innerWidth });
      };
      const watch = new ResizeObserver(tell);
      watch.observe(root);
      if (document.body) watch.observe(document.body);
      window.addEventListener('load', tell);
      window.addEventListener('resize', tell);
      tell();
    })();
    """

    public static let framesBeforeBlank = 240
    public static let countFrames = "countShownFrames()"

    public static let tellFrames = """
    let counting = 0;
    function countShownFrames() {
      const turn = ++counting;
      let shown = 0;
      const next = () => {
        if (turn !== counting) return;
        shown += 1;
        if ([18, 90, \(framesBeforeBlank)].includes(shown)) window.webkit.messageHandlers.\(messages).postMessage({ frames: shown });
        if (shown < \(framesBeforeBlank)) requestAnimationFrame(next);
      };
      requestAnimationFrame(next);
    }
    """

    public static let fitVectors = """
    for (const picture of document.querySelectorAll('body > svg')) {
      const width = parseFloat(picture.getAttribute('width'));
      const height = parseFloat(picture.getAttribute('height'));
      if (!picture.hasAttribute('viewBox') && width > 0 && height > 0) picture.setAttribute('viewBox', `0 0 ${width} ${height}`);
      picture.removeAttribute('width');
      picture.removeAttribute('height');
    }
    """

    public let body: Data
    public let charset: String?

    public init(_ data: Data, isVector: Bool) {
        guard isVector else {
            body = data
            charset = HTMLCharset.mustBeTold(for: data) ? "utf-8" : nil
            return
        }
        let picture = String(decoding: data, as: UTF8.self)
        let drawn = picture.range(of: "<svg", options: .caseInsensitive).map { String(picture[$0.lowerBound...]) } ?? picture
        body = Data("<!DOCTYPE html><html><head><style>body{margin:0}body>svg{display:block;width:100%;height:auto}</style></head><body>\(drawn)</body></html>".utf8)
        charset = "utf-8"
    }

    public var headers: [String: String] {
        [
            "Content-Type": charset.map { "text/html; charset=\($0)" } ?? "text/html",
            "Content-Security-Policy": Self.policy,
            "Cache-Control": "no-store",
        ]
    }

    @concurrent
    public static func read(_ url: URL, isVector: Bool) async -> DrawingPage? {
        guard let data = try? Data(contentsOf: url), !data.isEmpty else { return nil }
        return DrawingPage(data, isVector: isVector)
    }
}

public enum BlankPicture {
    private static let tolerance = 3

    public static func isBlank(_ pixels: [UInt8], bytesPerPixel: Int) -> Bool {
        guard bytesPerPixel > 0, pixels.count >= bytesPerPixel else { return true }
        return pixels.indices.allSatisfy { abs(Int(pixels[$0]) - Int(pixels[$0 % bytesPerPixel])) <= tolerance }
    }
}
