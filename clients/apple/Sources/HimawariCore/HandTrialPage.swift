import Foundation

public struct HandTrialScene: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case measuring
        case target
        case field
        case done
    }

    public let kind: Kind
    public let mark: Int
    public let cells: [Bool]
    public let at: HandTrialPoint?
    public let note: String

    public init(kind: Kind, mark: Int, at: HandTrialPoint?, note: String) {
        self.kind = kind
        self.mark = mark
        cells = HandTrialLayout.cells(for: mark)
        self.at = at
        self.note = note
    }
}

public enum HandTrialNote: Equatable, Sendable {
    case ready(width: Double, height: Double)
    case touched(mark: Int, at: HandTrialPoint)
    case focused(mark: Int)
    case pasted(mark: Int, text: String)

    private struct Wire: Decodable {
        let kind: String
        let mark: Int?
        let x: Double?
        let y: Double?
        let text: String?
    }

    public init?(_ body: Data) {
        guard let wire = try? JSONDecoder().decode(Wire.self, from: body) else { return nil }
        switch (wire.kind, wire.mark, wire.x, wire.y, wire.text) {
        case let ("ready", _, x?, y?, _) where x > 100 && y > 100: self = .ready(width: x, height: y)
        case let ("touched", mark?, x?, y?, _): self = .touched(mark: mark, at: HandTrialPoint(x: x, y: y))
        case let ("focused", mark?, _, _, _): self = .focused(mark: mark)
        case let ("pasted", mark?, _, _, text?): self = .pasted(mark: mark, text: text)
        default: return nil
        }
    }
}

public struct HandTrialRequest: Equatable, Sendable {
    public let method: String
    public let path: String
    public let body: Data

    public enum Reading: Equatable, Sendable {
        case needsMore
        case refused
        case whole(HandTrialRequest)
    }

    private static let longest = 65_536

    public static func read(_ bytes: Data) -> Reading {
        guard bytes.count <= longest else { return .refused }
        guard let gap = bytes.range(of: Data("\r\n\r\n".utf8)) else { return .needsMore }
        guard let head = String(bytes: bytes[bytes.startIndex..<gap.lowerBound], encoding: .utf8) else { return .refused }
        let lines = head.components(separatedBy: "\r\n")
        let words = lines[0].split(separator: " ")
        guard words.count == 3 else { return .refused }
        var length = 0
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1)
            guard parts.count == 2, parts[0].lowercased() == "content-length" else { continue }
            guard let declared = Int(parts[1].trimmingCharacters(in: .whitespaces)), (0...longest).contains(declared) else { return .refused }
            length = declared
        }
        let rest = bytes[gap.upperBound...]
        guard rest.count >= length else { return .needsMore }
        return .whole(HandTrialRequest(method: String(words[0]), path: String(words[1]), body: Data(rest.prefix(length))))
    }

    public static func answer(_ status: String, type: String, body: Data) -> Data {
        let head = "HTTP/1.1 \(status)\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        return Data(head.utf8) + body
    }
}

public enum HandTrialPage {
    public static let pastings = [
        "今天天气怎么样",
        "明天上午十点开会，别忘了带电脑。",
        "买牛奶、鸡蛋和面包",
        "第 3 版方案我看过了，可以开始做。",
        "“引号”和（括号）也要对",
        "北京到上海 G7 次，14:00 开",
        "价格是 ¥199.50，打 8 折",
        "向日葵🌻开了",
        "繁體字也要能貼：臺灣、憂鬱",
        "这一段长一点，用来看长句子会不会少字：早上起来先看一眼日程，再把昨天没回的消息回完，然后出门。",
    ]

    public static func targets(width: Double, height: Double, count: Int, using random: inout some RandomNumberGenerator) -> [HandTrialPoint] {
        let columns = 5
        let rows = Int((Double(count) / Double(columns)).rounded(.up))
        let side = HandTrialLayout.targetSize / 2 + 12
        let top = HandTrialLayout.clearTop + 30
        let bottom = HandTrialLayout.clearBottom + 30
        let cellWidth = (width - 2 * side) / Double(columns)
        let cellHeight = (height - top - bottom) / Double(rows)
        let near = HandTrialLayout.targetSize * 2
        let spots = (0..<count).map { index in
            HandTrialPoint(
                x: side + (Double(index % columns) + Double.random(in: 0...1, using: &random)) * cellWidth,
                y: top + (Double(index / columns) + Double.random(in: 0...1, using: &random)) * cellHeight
            )
        }
        var left = spots.shuffled(using: &random)
        var ordered: [HandTrialPoint] = []
        while !left.isEmpty {
            let next = left.firstIndex { spot in ordered.last.map { $0.distance(to: spot) > near } ?? true } ?? 0
            ordered.append(left.remove(at: next))
        }
        return ordered
    }

    public static func html(base: String) -> String {
        """
        <!DOCTYPE html>
        <html lang="zh-CN" translate="no" class="notranslate">
        <head>
        <meta charset="utf-8">
        <meta name="google" content="notranslate">
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
        <title>点手机试验</title>
        <style>
        html,body{margin:0;height:100%;overflow:hidden;background:#fff;color:#111;color-scheme:light;font:17px/1.5 -apple-system,sans-serif;touch-action:none;-webkit-user-select:none;user-select:none}
        .anchor,.cell{position:fixed}
        .anchor{top:\(HandTrialLayout.anchorInset)px;width:\(HandTrialLayout.anchorSize)px;height:\(HandTrialLayout.anchorSize)px}
        #left{left:\(HandTrialLayout.anchorInset)px;background:#0ff}
        #right{right:\(HandTrialLayout.anchorInset)px;background:#ff0}
        .cell{width:\(HandTrialLayout.cellSize)px;height:\(HandTrialLayout.cellSize)px;top:\(HandTrialLayout.anchorCentre - HandTrialLayout.cellSize / 2)px}
        #note{position:fixed;top:44px;left:0;right:0;text-align:center}
        #target{position:fixed;width:\(HandTrialLayout.targetSize)px;height:\(HandTrialLayout.targetSize)px;background:#f0f}
        #field{position:fixed;left:40px;right:40px;top:180px;height:72px;box-sizing:border-box;border:0;border-radius:0;padding:8px;margin:0;width:calc(100% - 80px);background:#f0f;color:#fff;caret-color:#f0f;font:17px/1.4 -apple-system,sans-serif;resize:none;-webkit-user-select:text;user-select:text}
        #beat{position:fixed;top:0;left:50%;width:4px;height:4px;background:#ddd}
        [hidden]{display:none}
        </style>
        </head>
        <body>
        <div id="left" class="anchor"></div><div id="right" class="anchor"></div>
        <div id="note"></div><div id="beat"></div>
        <div id="target" hidden></div>
        <textarea id="field" hidden autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>
        <script>
        const base=\(quoted(base)),bits=\(HandTrialLayout.markBits),anchor=\(HandTrialLayout.anchorCentre),size=\(HandTrialLayout.cellSize),half=\(HandTrialLayout.targetSize / 2);
        const by=id=>document.getElementById(id),cells=[];
        let scene=null,settling=0;
        for(let i=0;i<=bits;i++){const cell=document.createElement('div');cell.className='cell';const first=anchor,last=innerWidth-anchor;cell.style.left=(first+(last-first)*(i+1)/(bits+2)-size/2)+'px';document.body.append(cell);cells.push(cell)}
        const show=next=>{if(scene&&scene.mark===next.mark&&scene.kind===next.kind)return;scene=next;cells.forEach((cell,i)=>cell.style.background=next.cells[i]?'#000':'#fff');by('note').textContent=next.note;by('target').hidden=next.kind!=='target';if(next.at){by('target').style.left=(next.at.x-half)+'px';by('target').style.top=(next.at.y-half)+'px'}by('field').blur();by('field').value='';by('field').hidden=next.kind!=='field'};
        const tell=async note=>{const answer=await fetch(base+'/note',{method:'POST',body:JSON.stringify(note)});if(answer.ok)show(await answer.json())};
        addEventListener('pointerdown',event=>{if(scene)tell({kind:'touched',mark:scene.mark,x:event.clientX,y:event.clientY})},{capture:true});
        by('field').addEventListener('focus',()=>tell({kind:'focused',mark:scene.mark}));
        by('field').addEventListener('input',()=>{clearTimeout(settling);const mark=scene.mark;settling=setTimeout(()=>tell({kind:'pasted',mark,text:by('field').value}),200)});
        const ask=async()=>{try{const answer=await fetch(base+'/scene');if(answer.ok)show(await answer.json())}catch{}setTimeout(ask,scene&&scene.kind==='done'?2000:120)};
        setInterval(()=>{by('beat').style.background=by('beat').style.background==='rgb(238, 238, 238)'?'#ddd':'rgb(238, 238, 238)'},100);
        tell({kind:'ready',x:innerWidth,y:innerHeight}).then(ask,ask);
        </script>
        </body>
        </html>
        """
    }

    private static func quoted(_ text: String) -> String {
        String(decoding: (try? JSONEncoder().encode(text)) ?? Data("\"\"".utf8), as: UTF8.self)
    }
}
