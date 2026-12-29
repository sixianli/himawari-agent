import json
import sys


PICTURE_STEP = "click on the picture"


def problems(report, pictures):
    found = []
    if report["grants"]["pictures"] != pictures:
        found.append(f"meant to run {'with' if pictures else 'without'} the screen recording permission, ran the other way")
    if pictures and PICTURE_STEP not in [step["name"] for step in report["steps"]]:
        found.append("never clicked on the picture")
    if report.get("problem"):
        found.append(f"stopped early: {report['problem']}")
    if not report["steps"]:
        found.append("no step ran")
    for step in report["steps"]:
        if not step["passed"]:
            found.append(f"{step['app']}: {step['name']} did not work: {step['note']}")
    typing = report["typing"]
    sent = typing["sentByTheTrial"] or typing["pressedOnKeyboard"]
    if sent == 0:
        found.append("nobody typed, so lost typing was not measured")
    elif typing["arrivedInOurWindow"] != sent:
        found.append(f"typed {sent} keys, {typing['arrivedInOurWindow']} arrived; {typing['pressedDuringMenus']} were pressed while a menu command ran")
    for loss in typing["focusLosses"]:
        found.append(f"{loss['wentTo']} came to the front during {loss['during'] or 'the start'}")
    if report["pointerMovedWithoutTheMouse"]:
        found.append("the pointer moved without the mouse")
    if not report["memory"]["goneAfterStop"]:
        found.append("the driver was still running after it was stopped")
    return found


def main():
    with open(sys.argv[1]) as file:
        report = json.load(file)
    pictures = {"yes": True, "no": False}[sys.argv[2]]
    found = problems(report, pictures)
    for line in found:
        print(f"MAC_DRIVER_TRIAL_PROBLEM {line}")
    megabytes = report["memory"]["peakBytes"] / 1_000_000
    print(f"MAC_DRIVER_TRIAL_{'FAILED' if found else 'PASSED'} pictures={sys.argv[2]} steps={len(report['steps'])} peak_memory_mb={megabytes:.0f}")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
