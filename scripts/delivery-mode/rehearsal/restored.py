import json
import sys

said = json.loads(sys.argv[1].split(" ", 1)[1])
passed = [json.loads(line.split(" ", 1)[1]) for line in sys.stdin if line.startswith("RESTORE_DRILL_PASSED ")]
read = passed[-1]["newest"] if passed else {}
wrong = [name for name in ("newestMessageCharacters", "computerFileBytes", "attachmentBytes") if not read.get(name)]
if read.get("attachmentSha256") != said["attachmentSha256"]:
    wrong.append("attachmentSha256")
if wrong:
    sys.exit("REHEARSAL_RESTORED_WRONG " + ",".join(wrong))
print("REHEARSAL_RESTORED messages=%d attachments=%d computerFiles=%d" % (read["messages"], read["attachments"], read["computerFiles"]))
