import { cloudKeepsExisting, playClock, saveCounter } from "../src/save-counter.ts"

const SIGNATURE = 0x08012025

function sector(counter, marker, id = 0, hours = 0, minutes = 0) {
  const bytes = new Uint8Array(0x1000)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, marker)
  view.setUint16(0x0e, hours, true)
  view.setUint8(0x10, minutes)
  view.setUint16(0xff4, id, true)
  view.setUint32(0xff8, SIGNATURE, true)
  view.setUint32(0xffc, counter, true)
  return bytes
}

function save(parts) {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

function check(label, actual, expected) {
  if (actual !== expected) throw new Error(`${label}: ${actual} !== ${expected}`)
}

const low = save([sector(4, 1), sector(9, 1)])
const high = save([sector(2, 2), sector(40, 2)])
const junk = new Uint8Array(128)
junk[0] = 7

check("max sector", saveCounter(low), 9)
check("high wins", cloudKeepsExisting(high, low), true)
check("newer upload", cloudKeepsExisting(low, high), false)
check("equal counter still uploads", cloudKeepsExisting(sector(9, 1), sector(9, 2)), false)
check("unreadable incoming", cloudKeepsExisting(low, junk), true)
check("unreadable existing", cloudKeepsExisting(junk, low), false)

const clockFile = save([sector(3, 1, 0, 0, 44), sector(9, 2, 1, 0, 1), sector(9, 2, 0, 2, 15)])
const clock = playClock(clockFile)
if (!clock) throw new Error("play time missing")
check("newest slot hours", clock.hours, 2)
check("newest slot minutes", clock.minutes, 15)
check("bad minutes", playClock(sector(1, 1, 0, 1, 70)), null)

console.log("save counter ok")
