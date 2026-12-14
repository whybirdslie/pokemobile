import "./style.css"
import { CloudAheadError, cloudConfigured, markSynced, noteLocalSram, pullSram, pushSram } from "./cloud"
import { store, type Lang } from "./db"
import { onSaveAdopted, prepareRoms, preloadEmulator, readSram, resumeAudio, startPrepared, toggleSpeed, whenSaveReady } from "./emu"
import { setStickEnabled } from "./stick"
import { normalizePhrase, showPhrase, suggestPhrase } from "./phrase"
import { isPatchedEmerald } from "./rom"
import { formatPlayTime, playClock } from "./save-counter"

const app = document.querySelector<HTMLElement>("#app")!
const game = document.querySelector<HTMLElement>("#game")!
const chrome = document.querySelector<HTMLElement>("#chrome")!
const status = document.querySelector<HTMLElement>("#status")!
const menu = document.querySelector<HTMLElement>("#menu")!
const menuToggle = document.querySelector<HTMLButtonElement>("#menu-toggle")!

let rom: Uint8Array | null = null
let language: Lang = "en"
let timer = 0
let draft = suggestPhrase()
let era = 0
let holdUpload = false
let aheadHash = ""
let tail: Promise<void> = Promise.resolve()

function setStatus(text: string) {
  status.textContent = text
}

async function refreshPhraseButton() {
  const button = document.querySelector<HTMLButtonElement>("#phrase")
  if (!button) return
  const key = await store.phrase()
  button.textContent = key ? showPhrase(key) : "Save phrase"
}

function setMenuOpen(open: boolean) {
  menu.hidden = !open
  menuToggle.setAttribute("aria-expanded", open ? "true" : "false")
}

function closeMenu() {
  document.querySelector("#layout")?.removeAttribute("open")
  setMenuOpen(false)
}

function panel(html: string) {
  app.hidden = false
  game.hidden = true
  chrome.hidden = true
  app.innerHTML = html
}

async function loadStoredRom() {
  const stored = await store.rom()
  if (!stored) return null
  const bytes = new Uint8Array(stored)
  return (await isPatchedEmerald(bytes)) ? bytes : null
}

async function tryDevRom() {
  if (!import.meta.env.DEV) return null
  const res = await fetch("/dev-rom")
  if (!res.ok) return null
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (!(await isPatchedEmerald(bytes))) return null
  await store.setRom(bytes)
  return bytes
}

function missingScreen(message = "Emerald++ is not on this phone yet.") {
  panel(`
    <div class="panel">
      <h1>Emerald++</h1>
      <p>${message}</p>
      <p>Choose the patched 32MB ROM from Files. This site does not host the game.</p>
      <label class="primary choice">Choose the patched ROM
        <input id="romfile" type="file" accept=".gba,application/octet-stream" hidden>
      </label>
      <p class="error" id="err"></p>
    </div>
  `)
  const err = document.querySelector<HTMLElement>("#err")!
  document.querySelector<HTMLInputElement>("#romfile")!.onchange = async (event) => {
    const file = (event.target as HTMLInputElement).files?.[0]
    if (!file) return
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (!(await isPatchedEmerald(bytes))) {
      err.textContent = "That file is not the patched Emerald++ ROM."
      return
    }
    await store.setRom(bytes)
    rom = bytes
    await showLanguage()
  }
}

async function showLanguage() {
  if (!rom) rom = (await loadStoredRom()) ?? (await tryDevRom())
  if (!rom) {
    missingScreen()
    return
  }
  const meta = await store.meta()
  if (meta?.language === "en" || meta?.language === "de") {
    language = meta.language
    panel(`
      <div class="panel">
        <h1>Emerald++</h1>
        <p id="wait">Getting the game ready.</p>
      </div>
    `)
    const wait = document.querySelector<HTMLElement>("#wait")!
    try {
      await prepareRoms(rom)
    } catch (cause) {
      wait.textContent = cause instanceof Error ? cause.message : "Could not prepare the game"
      return
    }
    const starter = document.createElement("button")
    await play({ preventDefault() {}, target: starter } as unknown as Event)
    return
  }
  panel(`
    <div class="panel">
      <h1>Emerald++</h1>
      <p>Names only. Menus stay English. The save is the same either way.</p>
      <div class="choices">
        <button class="choice" id="en" type="button">English names</button>
        <button class="choice" id="de" type="button">German names</button>
      </div>
      <p id="wait">Getting the game ready.</p>
    </div>
  `)
  const wait = document.querySelector<HTMLElement>("#wait")!
  try {
    await prepareRoms(rom)
    wait.textContent = "Tap a language to play."
  } catch (cause) {
    wait.textContent = cause instanceof Error ? cause.message : "Could not prepare the game"
    return
  }
  for (const lang of ["en", "de"] as const) {
    const button = document.querySelector<HTMLButtonElement>(`#${lang}`)!
    button.setAttribute("aria-pressed", String(language === lang))
    button.onclick = (event) => {
      language = lang
      void play(event)
    }
  }
}

async function rememberLanguage(next: Lang) {
  const meta = await store.meta()
  await store.setMeta({
    sha256: meta?.sha256 ?? "",
    dirty: meta?.dirty ?? false,
    updatedAt: meta?.updatedAt ?? Date.now(),
    language: next,
    ...(meta?.base ? { base: meta.base } : {}),
  })
}

function enqueue(job: () => Promise<void>) {
  const run = tail.then(job, job)
  tail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

onSaveAdopted(async (bytes) => {
  if (holdUpload) return
  const seen = era
  await enqueue(async () => {
    if (seen !== era || holdUpload) return
    await noteLocalSram(bytes, language)
  })
})

async function play(event: Event) {
  if (!rom) return
  await rememberLanguage(language)
  const names = document.querySelector("#names")
  if (names) names.textContent = language === "de" ? "English names" : "German names"
  app.hidden = true
  game.hidden = false
  chrome.hidden = false
  closeMenu()
  await refreshPhraseButton()
  setStatus("On this phone")
  const bootStatus = sessionStorage.getItem("emerald-boot-status")
  if (bootStatus) {
    sessionStorage.removeItem("emerald-boot-status")
    setStatus(bootStatus)
  }
  const hadSave = ((await store.sram())?.byteLength ?? 0) >= 64
  const sramBuf = await store.sram()
  try {
    startPrepared(language, sramBuf ? new Uint8Array(sramBuf) : null, event)
    if (hadSave) void whenSaveReady().then(() => flushSram())
  } catch (cause) {
    missingScreen(cause instanceof Error ? cause.message : "Could not start")
    return
  }
  try {
    await navigator.wakeLock.request("screen")
  } catch {
    /* installed mode is more likely to allow this */
  }
  window.clearInterval(timer)
  timer = window.setInterval(() => void flushSram(), 15000)
}

let lastCloudPush = 0
const CLOUD_GAP = 120000

async function storedSram() {
  const stored = await store.sram()
  if (!stored || stored.byteLength < 64) return null
  return new Uint8Array(stored)
}

async function flushSram(force = false) {
  if (holdUpload) return
  const seen = era
  const live = readSram()
  const bytes = live && live.byteLength >= 64 ? live : force ? await storedSram() : null
  if (!bytes || seen !== era || holdUpload) return
  await enqueue(async () => {
    if (seen !== era || holdUpload) return
    await noteLocalSram(bytes, language)
  })
  if (seen !== era || holdUpload) return
  if (!cloudConfigured() || !(await store.phrase())) return
  const meta = await store.meta()
  if (!meta?.sha256) return
  if (!force && meta.base === meta.sha256) return
  if (!force && meta.sha256 === aheadHash) return
  if (!force && Date.now() - lastCloudPush < CLOUD_GAP) return
  lastCloudPush = Date.now()
  setStatus("Uploading")
  try {
    const saved = await pushSram(bytes, force)
    if (seen !== era || holdUpload) return
    if (seen !== era || holdUpload) return
    await enqueue(async () => {
      if (seen !== era || holdUpload) return
      const current = await store.meta()
      if (current?.sha256 && current.sha256 !== saved.hash) return
      await markSynced(saved.hash, saved.updatedAt, language)
    })
    if (seen !== era || holdUpload) return
    aheadHash = ""
    setStatus("Synced")
  } catch (err) {
    if (seen !== era || holdUpload) return
    if (err instanceof CloudAheadError) {
      aheadHash = (await store.meta())?.sha256 ?? ""
      setStatus("Cloud is ahead")
      return
    }
    setStatus("Upload failed")
  }
}

async function paintRestore() {
  const button = document.querySelector<HTMLButtonElement>("#restore-phone")
  if (!button) return
  const backup = await store.sramBackup()
  button.hidden = !backup || backup.byteLength < 64
}

function played(bytes: Uint8Array | null) {
  if (!bytes || bytes.byteLength < 64) return "no save"
  return formatPlayTime(playClock(bytes))
}

async function loadCloud() {
  if (!(await store.phrase())) {
    setStatus("Set a save phrase first")
    return
  }
  setStatus("Checking cloud save")
  let cloud: Awaited<ReturnType<typeof pullSram>>
  try {
    cloud = await pullSram()
  } catch {
    setStatus("Load failed")
    return
  }
  if (!cloud) {
    setStatus("No cloud save")
    return
  }
  const live = readSram()
  const local = live && live.byteLength >= 64 ? live : await storedSram()
  const cloudTime = played(cloud.bytes)
  const phoneTime = played(local)
  const question = local
    ? `Cloud save played ${cloudTime}. This phone played ${phoneTime}. Replace the save on this phone with the cloud save?`
    : `Cloud save played ${cloudTime}. This phone has no save. Load the cloud save?`
  if (!confirm(question)) {
    setStatus("On this phone")
    return
  }
  holdUpload = true
  era += 1
  setStatus("Loading")
  try {
    await enqueue(async () => {
      const live = readSram()
      const current = live && live.byteLength >= 64 ? live : await storedSram()
      if (current) await store.setSramBackup(current)
      await store.setSram(cloud.bytes)
      await store.setSramPin(true)
      await markSynced(cloud.sha256, cloud.updatedAt, language)
    })
    aheadHash = ""
    sessionStorage.setItem("emerald-boot-status", "Loaded cloud save")
    location.reload()
  } catch {
    holdUpload = false
    setStatus("Load failed")
  }
}

async function restorePhone() {
  const backup = await store.sramBackup()
  if (!backup || backup.byteLength < 64) {
    setStatus("No phone backup")
    return
  }
  if (!confirm("Put back the save from before the last cloud load?")) return
  const bytes = new Uint8Array(backup)
  holdUpload = true
  era += 1
  try {
    await enqueue(async () => {
      await noteLocalSram(bytes, language)
      await store.setSramPin(true)
    })
    aheadHash = ""
    sessionStorage.setItem("emerald-boot-status", "Phone save restored")
    location.reload()
  } catch {
    holdUpload = false
    setStatus("Restore failed")
  }
}

function showPhraseModal() {
  const existing = document.querySelector("#phrase-modal")
  if (existing) existing.remove()
  const modal = document.createElement("div")
  modal.id = "phrase-modal"
  modal.className = "modal"
  modal.innerHTML = `
    <form class="panel" id="phrase-form">
      <h1>Save phrase</h1>
      <p>Three words you can say. This phone uploads its save to those words. Load cloud save in the menu copies that file onto this phone. Anyone who knows the words can open it.</p>
      <p class="phrase" id="words"></p>
      <button class="primary" type="submit">Use these words</button>
      <button class="choice" type="button" id="another">Different words</button>
      <label>Or type your own
        <input id="own" name="own" autocomplete="off" placeholder="river moss lantern">
      </label>
      <p class="error" id="phrase-err"></p>
      <button class="ghost" type="button" id="phrase-close">Close</button>
    </form>
  `
  document.body.appendChild(modal)
  const words = modal.querySelector<HTMLElement>("#words")!
  const err = modal.querySelector<HTMLElement>("#phrase-err")!
  const own = modal.querySelector<HTMLInputElement>("#own")!
  const paint = () => {
    words.textContent = showPhrase(normalizePhrase(draft) || "")
  }
  paint()
  modal.querySelector<HTMLButtonElement>("#another")!.onclick = () => {
    draft = suggestPhrase()
    own.value = ""
    err.textContent = ""
    paint()
  }
  modal.querySelector<HTMLButtonElement>("#phrase-close")!.onclick = () => modal.remove()
  modal.querySelector<HTMLFormElement>("#phrase-form")!.onsubmit = async (event) => {
    event.preventDefault()
    const typed = own.value.trim()
    const key = normalizePhrase(typed || draft)
    if (!key) {
      err.textContent = "Use 2 to 4 words, letters only."
      return
    }
    await store.setPhrase(key)
    draft = showPhrase(key)
    await refreshPhraseButton()
    modal.remove()
    if (!cloudConfigured()) {
      setStatus("On this phone")
      return
    }
    await flushSram(true)
  }
}

menuToggle.onclick = (event) => {
  event.stopPropagation()
  void paintRestore()
  setMenuOpen(menu.hidden)
}

menu.onclick = (event) => event.stopPropagation()

document.addEventListener("pointerdown", (event) => {
  if (menu.hidden || chrome.hidden) return
  const target = event.target
  if (target instanceof Node && (chrome.contains(target) || menu.contains(target))) return
  closeMenu()
})

document.querySelector<HTMLButtonElement>("#names")!.onclick = () => {
  closeMenu()
  window.clearInterval(timer)
  const next: Lang = language === "en" ? "de" : "en"
  void rememberLanguage(next).then(async () => {
    language = next
    await flushSram(true)
    location.reload()
  })
}

document.querySelector<HTMLButtonElement>("#phrase")!.onclick = () => {
  closeMenu()
  showPhraseModal()
}

const speedButtons = document.querySelector<HTMLElement>("#speeds")!
function paintSpeed(rate: number) {
  speedButtons.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.rate) === rate))
  })
}
speedButtons.onclick = (event) => {
  const button = (event.target as HTMLElement | null)?.closest("button")
  if (!(button instanceof HTMLButtonElement)) return
  const rate = Number(button.dataset.rate)
  if (rate !== 1.5 && rate !== 2 && rate !== 3) return
  paintSpeed(toggleSpeed(rate))
}

const SCALE_KEY = "emerald-land-scale"

function applyLandScale(percent: number) {
  const clamped = Math.min(100, Math.max(70, Math.round(percent)))
  document.documentElement.style.setProperty("--land-scale", String(clamped / 100))
  localStorage.setItem(SCALE_KEY, String(clamped))
  const readout = document.querySelector("#screen-readout")
  const range = document.querySelector<HTMLInputElement>("#screen-range")
  if (readout) readout.textContent = `${clamped}%`
  if (range && range.value !== String(clamped)) range.value = String(clamped)
}

const LIFT_KEY = "emerald-pad-lift"

function applyPadLift(px: number) {
  const clamped = Math.min(220, Math.max(20, Math.round(px)))
  document.documentElement.style.setProperty("--pad-lift", `${clamped}px`)
  localStorage.setItem(LIFT_KEY, String(clamped))
  const readout = document.querySelector("#pad-readout")
  const range = document.querySelector<HTMLInputElement>("#pad-range")
  if (readout) readout.textContent = String(clamped)
  if (range && range.value !== String(clamped)) range.value = String(clamped)
}

const padRange = document.querySelector<HTMLInputElement>("#pad-range")!
const savedLift = localStorage.getItem(LIFT_KEY)
const storedLift = savedLift == null ? 150 : Number(savedLift)
applyPadLift(Number.isFinite(storedLift) ? storedLift : 150)
padRange.oninput = () => applyPadLift(Number(padRange.value))

const screenRange = document.querySelector<HTMLInputElement>("#screen-range")!
const saved = localStorage.getItem(SCALE_KEY)
const storedScale = saved == null ? 92 : Number(saved)
applyLandScale(Number.isFinite(storedScale) ? storedScale : 92)
screenRange.oninput = () => applyLandScale(Number(screenRange.value))

const MOVE_KEY = "emerald-move"

function applyMove(mode: "stick" | "dpad") {
  document.documentElement.classList.toggle("move-dpad", mode === "dpad")
  setStickEnabled(mode === "stick")
  localStorage.setItem(MOVE_KEY, mode)
  document.querySelectorAll<HTMLButtonElement>("#move button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.move === mode))
  })
}

const moveGroup = document.querySelector<HTMLElement>("#move")!
const savedMove = localStorage.getItem(MOVE_KEY)
applyMove(savedMove === "dpad" ? "dpad" : "stick")
moveGroup.onclick = (event) => {
  const button = (event.target as HTMLElement | null)?.closest("button")
  if (!(button instanceof HTMLButtonElement)) return
  const mode = button.dataset.move
  if (mode !== "stick" && mode !== "dpad") return
  applyMove(mode)
}

document.querySelector<HTMLButtonElement>("#load-cloud")!.onclick = () => {
  closeMenu()
  void loadCloud()
}

document.querySelector<HTMLButtonElement>("#replace-cloud")!.onclick = () => {
  closeMenu()
  if (!confirm("Overwrite the cloud save with this phone?")) return
  void flushSram(true)
}

document.querySelector<HTMLButtonElement>("#restore-phone")!.onclick = () => {
  closeMenu()
  void restorePhone()
}

document.querySelector<HTMLButtonElement>("#export")!.onclick = async () => {
  closeMenu()
  const bytes = readSram() ?? (await store.sram())
  if (!bytes) return
  const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const copy = new ArrayBuffer(raw.byteLength)
  new Uint8Array(copy).set(raw)
  const file = new File([copy], "emeraldpp.sav", {
    type: "application/octet-stream",
  })
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file] })
    return
  }
  const link = document.createElement("a")
  link.href = URL.createObjectURL(file)
  link.download = file.name
  link.click()
}

document.addEventListener("pointerdown", () => resumeAudio())
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void flushSram(true)
  else resumeAudio()
})

window.addEventListener("pagehide", () => {
  if (holdUpload) return
  const bytes = readSram()
  if (bytes) void noteLocalSram(bytes, language)
})

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js")
}

async function start() {
  rom = (await loadStoredRom()) ?? (await tryDevRom())
  void preloadEmulator()
  const phrase = await store.phrase()
  if (phrase) draft = showPhrase(phrase)
  const ready = showLanguage()
  await ready
}

void start()

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !cloudConfigured()) return
  void store.phrase().then((phrase) => {
    if (!phrase) return
    void flushSram()
  })
})
