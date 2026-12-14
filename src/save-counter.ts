const SECTOR = 0x1000
const SECTOR_SIGNATURE = 0x08012025

export function saveCounter(bytes: Uint8Array) {
  if (bytes.byteLength < SECTOR) return -1
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let best = -1
  for (let offset = 0; offset + SECTOR <= bytes.byteLength; offset += SECTOR) {
    if (view.getUint32(offset + 0xff8, true) !== SECTOR_SIGNATURE) continue
    const counter = view.getUint32(offset + 0xffc, true)
    if (counter > best) best = counter
  }
  return best
}

export interface PlayClock {
  hours: number
  minutes: number
  seconds: number
}

// Continue-screen clock from the newest Emerald save slot. SaveBlock2 is section 0.
export function playClock(bytes: Uint8Array): PlayClock | null {
  if (bytes.byteLength < SECTOR) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const best = saveCounter(bytes)
  if (best < 0) return null
  for (let offset = 0; offset + SECTOR <= bytes.byteLength; offset += SECTOR) {
    if (view.getUint32(offset + 0xff8, true) !== SECTOR_SIGNATURE) continue
    if (view.getUint32(offset + 0xffc, true) !== best) continue
    if (view.getUint16(offset + 0xff4, true) !== 0) continue
    const hours = view.getUint16(offset + 0x0e, true)
    const minutes = view.getUint8(offset + 0x10)
    const seconds = view.getUint8(offset + 0x11)
    if (minutes > 59 || seconds > 59) return null
    return { hours, minutes, seconds }
  }
  return null
}

export function formatPlayTime(clock: PlayClock | null) {
  if (!clock) return "unreadable"
  return `${clock.hours}:${String(clock.minutes).padStart(2, "0")}`
}

// True when the stored cloud file should be left in place.
export function cloudKeepsExisting(existing: Uint8Array, incoming: Uint8Array) {
  if (existing.byteLength < 64) return false
  const have = saveCounter(existing)
  if (have < 0) return false
  const next = saveCounter(incoming)
  if (next < 0) return true
  return next < have
}
