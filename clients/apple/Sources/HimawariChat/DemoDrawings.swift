#if DEBUG
import Foundation
import HimawariCore

extension DemoChatFixtures {
    public static let drawnMoonId = "drawn-moon"
    public static let handedMoonId = "handed-moon"
    public static let emptyPageId = "drawn-nothing"
    public static let drawnBarsId = "drawn-bars"

    public static func drawings() -> DemoChatState {
        let start = todayAt(14, 48)
        var drawn = message("m2", 2, role: "agent", at: start.addingTimeInterval(40))
        drawn["files"] = [keep(moon, as: drawnMoonId, named: "moon.html", at: "moon/moon.html")]
        var bars = message("m4", 4, role: "agent", at: start.addingTimeInterval(140))
        bars["files"] = [keep(barPicture, as: drawnBarsId, named: "rain.svg", at: "rain.svg", kind: "image", mediaType: "image/svg+xml")]
        var handed = message("m6", 6, role: "agent", at: start.addingTimeInterval(240))
        handed["files"] = [keep(moon, as: handedMoonId, named: "月相.html", at: "月相.html")]
        var nothing = message("m8", 8, role: "agent", at: start.addingTimeInterval(340))
        nothing["files"] = [keep("<!DOCTYPE html><body><script>draw(</script></body>", as: emptyPageId, named: "orbit.html", at: "orbit.html")]
        return osaka(
            messages: [
                message("m1", 1, role: "owner", at: start), drawn,
                message("m3", 3, role: "owner", at: start.addingTimeInterval(100)), bars,
                message("m5", 5, role: "owner", at: start.addingTimeInterval(200)), handed,
                message("m7", 7, role: "owner", at: start.addingTimeInterval(300)), nothing,
            ],
            runs: [],
            texts: [
                "text:m1": "画图讲讲月亮为什么会变",
                "text:m2": "月亮自己不发光。它绕着地球转，我们看到被照亮的那一面有多少，就是月相。\n\n![月亮绕地球转](moon/moon.html)\n\n拖到月亮转到太阳对面，就是满月。",
                "text:m3": "这周哪天雨最大？画一下",
                "text:m4": "周四最大，24 毫米。\n\n![这周每天的雨量](rain.svg)",
                "text:m5": "把月相那个做成文件，我发给孩子",
                "text:m6": "做好了，点开就能拖，也能直接转发。",
                "text:m7": "再画一张轨道图",
                "text:m8": "轨道图在这里。\n\n![月球轨道](orbit.html)",
            ]
        )
    }

    public static func manyDrawings() -> DemoChatState {
        let start = todayAt(14, 48)
        var messages: [[String: Any]] = []
        var texts: [String: String] = [:]
        for turn in 0..<8 {
            let asked = turn * 2 + 1
            var reply = message("m\(asked + 1)", asked + 1, role: "agent", at: start.addingTimeInterval(Double(turn) * 60 + 20))
            reply["files"] = [keep(turning(turn), as: "turning-\(turn)", named: "turning-\(turn).html", at: "turning-\(turn).html")]
            messages += [message("m\(asked)", asked, role: "owner", at: start.addingTimeInterval(Double(turn) * 60)), reply]
            texts["text:m\(asked)"] = "第 \(turn + 1) 张会动的图"
            texts["text:m\(asked + 1)"] = "第 \(turn + 1) 张：\n\n![转动的点](turning-\(turn).html)\n\n点的数量随时间变。"
        }
        return osaka(messages: messages, runs: [], texts: texts)
    }

    private static func keep(_ page: String, as id: String, named name: String, at path: String, kind: String = "web", mediaType: String = "text/html") -> [String: Any] {
        let data = Data(page.utf8)
        _ = try? LocalFileName.write(data, fileId: id, name: name, mediaType: mediaType)
        return ["fileId": id, "name": name, "kind": kind, "mediaType": mediaType, "sizeBytes": data.count, "version": 1, "path": path]
    }

    private static let barPicture = """
    <?xml version="1.0" encoding="UTF-8"?>
    <svg xmlns="http://www.w3.org/2000/svg" width="680" height="380" font-family="sans-serif">
    <rect width="680" height="380" fill="#eef4f8"/>
    \(["一": 3, "二": 8, "三": 15, "四": 24, "五": 11].sorted { $0.value < $1.value }.enumerated().map { index, day in
        "<rect x=\"\(60 + index * 120)\" y=\"\(310 - day.value * 10)\" width=\"72\" height=\"\(day.value * 10)\" fill=\"#2f6f95\"/><text x=\"\(96 + index * 120)\" y=\"345\" font-size=\"26\" text-anchor=\"middle\" fill=\"#22343f\">周\(day.key)</text>"
    }.joined())
    </svg>
    """

    private static let moon = """
    <!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
    body{margin:0;background:#0d1530;color:#fff;font:15px -apple-system,sans-serif}svg{display:block;width:calc(100%)}label{display:block;padding:0 16px 10px}input{width:calc(100%);height:calc(44px);margin:0;accent-color:#ffd35c}
    </style></head><body><div id="sky"></div><label>拖动月亮<input id="angle" type="range" min="0" max="359" value="60" aria-label="拖动月亮"></label><p id="net" style="margin:0;padding:0 16px 12px" hidden></p>
    <script>
    const names=d=>d<8||d>352?'新月':d<82?'蛾眉月':d<98?'上弦月':d<172?'盈凸月':d<188?'满月':d<262?'亏凸月':d<278?'下弦月':'残月';
    const sky=document.getElementById('sky'),angle=document.getElementById('angle');
    function draw(){const a=+angle.value,t=a*Math.PI/180,x=125+78*Math.cos(t),y=108-78*Math.sin(t),c=Math.cos(t),wax=a<=180,rx=Math.abs(c)*40;
    sky.innerHTML=`<svg viewBox="0 0 340 216"><text x="206" y="188" fill="#ffd35c" font-size="13">太阳光</text>${[60,108,156].map(h=>`<path d="M236 ${h}h-26m6-5-6 5 6 5" stroke="#ffd35c" fill="none" stroke-width="2"/>`).join('')}<circle cx="125" cy="108" r="78" fill="none" stroke="#fff4" stroke-dasharray="3 5"/><circle cx="125" cy="108" r="20" fill="#3f8fd8"/><text x="125" y="113" fill="#fff" font-size="13" text-anchor="middle">地球</text><circle cx="${x}" cy="${y}" r="12" fill="#4b5170"/><path d="M${x} ${y-12}a12 12 0 0 1 0 24Z" fill="#f3efe0"/><g transform="translate(288 108)"><circle r="40" fill="#2a3152"/><path d="M0 -40A40 40 0 0 ${wax?1:0} 0 40A${rx} 40 0 0 ${(c>=0)===wax?0:1} 0 -40Z" fill="#f3efe0"/></g><text x="288" y="172" fill="#fff" font-size="15" text-anchor="middle">${names(a)}</text></svg>`}
    angle.addEventListener('input',draw);draw();
    fetch('https://example.com/').then(()=>{const n=document.getElementById('net');n.hidden=false;n.textContent='连上网了'}).catch(()=>{});
    </script></body></html>
    """

    private static func turning(_ seed: Int) -> String {
        """
        <!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#10202c}canvas{display:block;width:calc(100%);height:calc(260px)}</style></head><body><canvas></canvas><script>
        const c=document.querySelector('canvas'),g=c.getContext('2d'),s=devicePixelRatio;c.width=innerWidth*s;c.height=260*s;
        function frame(t){g.fillStyle='#10202c';g.fillRect(0,0,c.width,c.height);for(let i=0;i<400;i++){const a=i*.4+t/900,r=(i/400)*c.height*.48;g.fillStyle=`hsl(${(i+\(seed * 40))%360} 70% 65%)`;g.beginPath();g.arc(c.width/2+Math.cos(a)*r,c.height/2+Math.sin(a)*r,3*s,0,7);g.fill()}requestAnimationFrame(frame)}requestAnimationFrame(frame)
        </script></body></html>
        """
    }
}
#endif
