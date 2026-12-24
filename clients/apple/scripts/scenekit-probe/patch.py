import sys
path, kind = sys.argv[1:]
s = open(path).read()
a = "        scene.background.contents = nil\n"
b = "        buildSymbol()\n    }\n"
i = s.index(a); j = s.index(b, i) + len("        buildSymbol()\n")
s = s[:i] + "        Self.committing {\n" + s[i:j] + "        }\n" + s[j:]
flush = "        SCNTransaction.flush()\n" if kind == "flush" else ""
s = s.replace("    func apply(_ pose: AvatarPose) {\n", """    static func committing(_ changes: () -> Void) {
        SCNTransaction.begin()
        SCNTransaction.animationDuration = 0
        changes()
        SCNTransaction.commit()
""" + flush + """    }

    func apply(_ pose: AvatarPose) {
        Self.committing { move(to: pose) }
    }

    private func move(to pose: AvatarPose) {
""", 1)
open(path, "w").write(s)
