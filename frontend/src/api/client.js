import axios from 'axios'
import { isStaticApiMode, staticApiAdapter } from './staticAdapter'

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '')
const STATIC_API_MODE = isStaticApiMode()

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000,
  ...(STATIC_API_MODE ? { adapter: staticApiAdapter } : {}),
})

// ── Retry interceptor — auto-retries on network errors and 5xx ──
const MAX_RETRIES = 2
const RETRY_DELAY_MS = 1500

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config
    if (!config) return Promise.reject(error)

    config.__retryCount = config.__retryCount || 0

    // Only retry idempotent requests (GET) or explicit retryable errors
    const isRetryable =
      config.method === 'get' &&
      config.__retryCount < MAX_RETRIES &&
      (!error.response || error.response.status >= 500 || error.code === 'ECONNABORTED' || error.code === 'ERR_NETWORK')

    if (isRetryable) {
      config.__retryCount += 1
      console.warn(`[api] Retry ${config.__retryCount}/${MAX_RETRIES}: ${config.method?.toUpperCase()} ${config.url}`)
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * config.__retryCount))
      return api(config)
    }

    return Promise.reject(error)
  }
)

// ── Connection health monitor ──
let _connectionOk = true
let _listeners = []

export function onConnectionChange(fn) {
  _listeners.push(fn)
  return () => { _listeners = _listeners.filter(l => l !== fn) }
}

export function isConnected() { return _connectionOk }

function _setConnected(val) {
  if (val !== _connectionOk) {
    _connectionOk = val
    _listeners.forEach(fn => { try { fn(val) } catch {} })
  }
}

// Mark disconnected on network errors, reconnected on any success
api.interceptors.response.use(
  (response) => { _setConnected(true); return response },
  (error) => {
    if (!error.response && (error.code === 'ERR_NETWORK' || error.code === 'ECONNABORTED')) {
      _setConnected(false)
    }
    return Promise.reject(error)
  }
)

// Periodic health ping (every 15s) re-checks connection when disconnected
let _healthInterval = null
function _startHealthPing() {
  if (_healthInterval) return
  _healthInterval = setInterval(async () => {
    if (_connectionOk) return  // Only ping when disconnected
    try {
      await axios.get(`${API_BASE_URL}/health`, { timeout: 5000 })
      _setConnected(true)
    } catch {
      // still disconnected
    }
  }, 15000)
}
if (!STATIC_API_MODE) _startHealthPing()

export { isStaticApiMode }
export default api
