const MANIFEST_URL = '/static-api/manifest.json'

let manifestPromise = null

function isPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function stringifyParam(value) {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (isPlainObject(value)) return JSON.stringify(value)
  return String(value)
}

function appendParams(searchParams, params = {}) {
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null) return
    if (Array.isArray(value)) {
      value.forEach(item => {
        if (item !== undefined && item !== null) searchParams.append(key, stringifyParam(item))
      })
    } else {
      searchParams.append(key, stringifyParam(value))
    }
  })
}

function normalizeSearchParams(searchParams) {
  const pairs = []
  searchParams.forEach((value, key) => pairs.push([key, value]))
  pairs.sort((a, b) => {
    if (a[0] === b[0]) return a[1].localeCompare(b[1])
    return a[0].localeCompare(b[0])
  })
  const normalized = new URLSearchParams()
  pairs.forEach(([key, value]) => normalized.append(key, value))
  return normalized.toString()
}

function joinPath(baseURL = '', url = '') {
  if (/^https?:\/\//i.test(url)) {
    const parsed = new URL(url)
    return { path: parsed.pathname, query: parsed.searchParams }
  }

  let basePath = baseURL || ''
  if (/^https?:\/\//i.test(basePath)) basePath = new URL(basePath).pathname
  basePath = basePath.replace(/\/+$/, '')

  let rawUrl = url || ''
  const parsed = new URL(rawUrl, window.location.origin)
  let path = parsed.pathname
  if (basePath && !path.startsWith(`${basePath}/`) && path !== basePath) {
    path = `${basePath}${path.startsWith('/') ? '' : '/'}${path}`
  }
  return { path, query: parsed.searchParams }
}

export function buildStaticKey(config) {
  const method = (config.method || 'get').toUpperCase()
  const { path, query } = joinPath(config.baseURL, config.url)
  appendParams(query, config.params)
  const queryString = normalizeSearchParams(query)
  return `${method} ${path}${queryString ? `?${queryString}` : ''}`
}

async function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(MANIFEST_URL, { cache: 'no-cache' }).then(async response => {
      if (!response.ok) throw new Error(`Static API manifest not found (${response.status})`)
      return response.json()
    })
  }
  return manifestPromise
}

function rejectWithResponse(config, status, detail) {
  const error = new Error(detail)
  error.config = config
  error.response = {
    data: { detail },
    status,
    statusText: status === 404 ? 'Not Found' : 'Static API Error',
    headers: {},
    config,
  }
  return Promise.reject(error)
}

export async function staticApiAdapter(config) {
  const key = buildStaticKey(config)
  const method = (config.method || 'get').toUpperCase()

  if (method !== 'GET') {
    return rejectWithResponse(
      config,
      405,
      'This Vercel deployment is a static snapshot. Run the local FastAPI app for scraping, analysis, and write actions.'
    )
  }

  const manifest = await loadManifest()
  const file = manifest.entries?.[key]

  if (!file) {
    return rejectWithResponse(config, 404, `No static snapshot entry for ${key}`)
  }

  const response = await fetch(`/static-api/${file}`, { cache: 'no-cache' })
  if (!response.ok) {
    return rejectWithResponse(config, response.status, `Static snapshot file missing for ${key}`)
  }

  const data = await response.json()
  return {
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config,
    request: null,
  }
}

export function isStaticApiMode() {
  return String(import.meta.env.VITE_STATIC_API_MODE || '').toLowerCase() === 'true'
}
