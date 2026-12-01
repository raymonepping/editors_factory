// The server's current time, ticking once a second. One shared timer for the app.
const now = ref(Date.now())
let serverOffset = 0

/** The server's clock: every stored timestamp was written by it. */
export function serverNow() {
  return Date.now() + serverOffset
}

export function syncServerTime(serverTime: number) {
  serverOffset = serverTime - Date.now()
}
let timer: ReturnType<typeof setInterval> | null = null

export function useNow() {
  if (!timer && import.meta.client) {
    timer = setInterval(() => { now.value = serverNow() }, 1000)
  }
  return now
}

export function formatSeconds(total: number) {
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
