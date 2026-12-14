import { store, type SaveMeta } from "./db"
import { sha256 } from "./rom"

export type SyncState = "local" | "synced" | "uploading" | "error" | "ahead"

export class CloudAheadError extends Error {
  constructor() {
    super("Cloud save is further along")
    this.name = "CloudAheadError"
  }
}

const saveUrl =
  (import.meta.env.VITE_SAVE_URL as string | undefined)?.replace(/\/$/, "") ||
  "https://pokemobile-saves.jeffreycheung2000.workers.dev"

const UPLOAD_MS = 15000

export function cloudConfigured() {
  return saveUrl.length > 0
}

function copyBytes(bytes: Uint8Array) {
  const copy = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(copy).set(bytes)
  return copy
}

export async function markSynced(hash: string, updatedAt: number, language: SaveMeta["language"]) {
  await store.setMeta({
    sha256: hash,
    base: hash,
    dirty: false,
    updatedAt,
    language,
  })
}

export async function pushSram(bytes: Uint8Array, force = false) {
  const key = await store.phrase()
  if (!saveUrl || !key) throw new Error("No save phrase")
  const hash = await sha256(bytes)
  const headers: Record<string, string> = { "content-type": "application/octet-stream" }
  if (force) headers["x-force"] = "1"
  const res = await fetch(`${saveUrl}/saves/${key}`, {
    method: "PUT",
    headers,
    body: copyBytes(bytes),
    signal: AbortSignal.timeout(UPLOAD_MS),
  })
  if (res.status === 409) throw new CloudAheadError()
  if (!res.ok) throw new Error("Could not upload the save")
  return {
    hash: res.headers.get("x-sha256") || hash,
    updatedAt: Number(res.headers.get("x-updated-at")) || Date.now(),
  }
}

export async function pullSram() {
  const key = await store.phrase()
  if (!saveUrl || !key) return null
  const res = await fetch(`${saveUrl}/saves/${key}`, { signal: AbortSignal.timeout(UPLOAD_MS) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error("Could not download the save")
  const bytes = new Uint8Array(await res.arrayBuffer())
  const hash = res.headers.get("x-sha256") || (await sha256(bytes))
  return { bytes, sha256: hash, updatedAt: Number(res.headers.get("x-updated-at")) || Date.now() }
}

function syncedBase(meta: SaveMeta | null) {
  if (!meta) return undefined
  if (meta.base) return meta.base
  if (!meta.dirty && meta.sha256) return meta.sha256
  return undefined
}

export async function noteLocalSram(bytes: Uint8Array, language: SaveMeta["language"]) {
  const hash = await sha256(bytes)
  const prev = await store.meta()
  const base = syncedBase(prev)
  await store.setSram(bytes)
  await store.setMeta({
    sha256: hash,
    base,
    dirty: base ? hash !== base : Boolean(prev?.dirty),
    updatedAt: Date.now(),
    language,
  })
  return prev?.sha256 !== hash
}
