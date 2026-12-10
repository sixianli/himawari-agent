#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const evaluation =
  /^\d{4}-\d{2}-\d{2} (\d{2}):(\d{2}):(\d{2}\.\d+) \S+\s+Himawari\[(\d+):(\w+)\].*\[(C[\d.]+):\d+\]\[(0x[0-9a-f]+)\] (Asyncing for external verify block|Returning from external verify block|Cancelled during verify block)/u;
const anonymousCancel =
  /^\d{4}-\d{2}-\d{2} (\d{2}):(\d{2}):(\d{2}\.\d+) \S+\s+Himawari\[(\d+):(\w+)\].*\[0x0\] Cancelled during verify block/u;
const stamp = /^\d{4}-\d{2}-\d{2} (\d{2}):(\d{2}):(\d{2}\.\d+) /u;
const trustStoreDownload =
  /trustd\[\d+:\w+\].*(Got notification about a new PKITrustSupplementals asset|\[com\.apple\.securityd:validupdate\] download started)/u;

function seconds(hours, minutes, rest) {
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(rest);
}

export function trustStalls(text, limitSeconds = 5) {
  const open = new Map();
  const stalls = [];
  const downloads = [];
  const answeredStart = new Map();
  let last = 0;
  for (const line of text.split("\n")) {
    const time = stamp.exec(line);
    if (time) last = seconds(time[1], time[2], time[3]);
    if (trustStoreDownload.test(line)) downloads.push(line.slice(0, 23));
    const cancelled = anonymousCancel.exec(line);
    if (cancelled) {
      const [, , , , pid, thread] = cancelled;
      for (const [key, begun] of open)
        if (begun.pid === pid && begun.thread === thread) open.delete(key);
      continue;
    }
    const match = evaluation.exec(line);
    if (!match) continue;
    const [, hours, minutes, rest, pid, thread, connection, pointer, kind] = match;
    const key = `${pid} ${connection} ${pointer}`;
    const at = seconds(hours, minutes, rest);
    if (kind.startsWith("Asyncing")) {
      open.set(key, { at, started: line.slice(0, 23), connection, pid, thread });
      continue;
    }
    const begun = open.get(key);
    if (!begun) continue;
    open.delete(key);
    answeredStart.set(pid, Math.max(answeredStart.get(pid) ?? 0, begun.at));
    if (at - begun.at > limitSeconds) {
      stalls.push({
        started: begun.started,
        connection: begun.connection,
        seconds: Number((at - begun.at).toFixed(2)),
      });
    }
  }
  for (const begun of open.values()) {
    if ((answeredStart.get(begun.pid) ?? 0) > begun.at) continue;
    if (last - begun.at > limitSeconds) {
      stalls.push({ started: begun.started, connection: begun.connection, seconds: null });
    }
  }
  return { stalls, downloads };
}

const trustPeer =
  /^\d{4}-\d{2}-\d{2} (\d{2}:\d{2}):\d{2}\.\d+ .*trustd\[\d+:\w+\].* activating connection: .*name=com\.apple\.trustd\.peer\[(\d+)\]/u;

export const trustFloodPerMinute = 300;

export function busiestTrustPeer(text) {
  const peers = new Map();
  for (const line of text.split("\n")) {
    const match = trustPeer.exec(line);
    if (!match) continue;
    const [, minute, pid] = match;
    const peer = peers.get(pid) ?? { pid, connections: 0, minutes: new Map() };
    peer.connections += 1;
    peer.minutes.set(minute, (peer.minutes.get(minute) ?? 0) + 1);
    peers.set(pid, peer);
  }
  let busiest = null;
  for (const peer of peers.values())
    if (!busiest || peer.connections > busiest.connections) busiest = peer;
  if (!busiest) return null;
  return {
    pid: busiest.pid,
    connections: busiest.connections,
    minutes: busiest.minutes.size,
    peakPerMinute: Math.max(...busiest.minutes.values()),
  };
}

function main(file) {
  const text = readFileSync(file, "utf8");
  const { stalls, downloads } = trustStalls(text);
  const busiest = busiestTrustPeer(text);
  if (busiest)
    console.log(
      `IOS_E2E_TRUST_BUSIEST_PEER pid=${busiest.pid} connections=${busiest.connections} minutes=${busiest.minutes} peak_per_minute=${busiest.peakPerMinute}`,
    );
  for (const at of downloads) console.log(`IOS_E2E_TRUST_STORE_DOWNLOAD at=${at}`);
  for (const stall of stalls) {
    console.log(
      `IOS_E2E_TRUST_STALL connection=${stall.connection} started=${stall.started} seconds=${stall.seconds ?? "never-returned"}`,
    );
  }
  if (busiest && busiest.peakPerMinute > trustFloodPerMinute) {
    console.log(
      `IOS_E2E_TRUST_FLOOD pid=${busiest.pid} peak_per_minute=${busiest.peakPerMinute} limit=${trustFloodPerMinute} one simulator process keeps the certificate service busy; see I-261130-njes`,
    );
    process.exitCode = 1;
  }
  if (downloads.length > 0 && process.env.GITHUB_ACTIONS === "true") {
    console.log(
      "IOS_E2E_TRUST_STORE_DOWNLOAD_HELP the simulator downloaded a trust store update after the update hosts were blocked; see I-261130-njes",
    );
    process.exitCode = 1;
  }
  if (stalls.length > 0) {
    console.log(
      "IOS_E2E_TRUST_STALL_HELP the simulator took more than 5 seconds to check a server certificate; see I-261130-njes",
    );
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
