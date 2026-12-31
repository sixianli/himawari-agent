import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const SIMULATOR_ROOM_MINUTES = 11;

export function simulatorRoom({ units, scenes, until, now = Date.now() }) {
  const left = Math.floor((until * 1000 - now) / 1000);
  const room = left >= SIMULATOR_ROOM_MINUTES * 60;
  if (room) return { room, lines: [`SIMULATOR_ROOM seconds_left=${left}`] };
  return {
    room,
    lines: [
      ...units.map(
        (unit) =>
          `::notice title=ui-test-left-for-main::UI_TEST_LEFT_FOR_MAIN ${unit} 时间不够没跑，合并后的整套测试会跑`,
      ),
      ...(scenes
        ? [
            `::notice title=apple-screens::没截图：这次检查只剩 ${left} 秒，不够模拟器开机；要看就手动跑 Apple screens，场景填 ${scenes}`,
          ]
        : []),
      `SIMULATOR_NO_ROOM seconds_left=${left} needed=${SIMULATOR_ROOM_MINUTES * 60}`,
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { room, lines } = simulatorRoom({
    units: JSON.parse(process.env.UNITS || "[]"),
    scenes: process.env.SCENES,
    until: Number(process.env.TESTS_UNTIL),
  });
  process.stdout.write(`${lines.join("\n")}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `room=${room}\n`);
}
