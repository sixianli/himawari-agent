import { readFileSync } from "node:fs";

const file = process.env["HIMAWARI_TEST_LATER_FILE"];
const realNow = Date.now.bind(Date);
let laterMs = 0;

function read() {
  try {
    laterMs = Number(readFileSync(file, "utf8")) || 0;
  } catch {}
}

read();
setInterval(read, 200).unref();
Date.now = () => realNow() + laterMs;
