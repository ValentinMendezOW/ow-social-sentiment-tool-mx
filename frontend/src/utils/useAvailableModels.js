import { useState, useEffect } from 'react'
import api from '../api/client'

let _cache = null

/**
 * Fetches the list of LLM deployment names available on the backend.
 * Result is cached in-memory so only one request fires per session.
 *
 * @param {string} [defaultModel] – optional preferred default model name
 * @returns {{ models: {value:string,label:string}[], raw: string[], defaultModel: string }}
 */
export default function useAvailableModels(defaultModel = 'gpt-5.4-mini') {
  const [raw, setRaw] = useState(_cache || [])

  useEffect(() => {
    if (_cache) return
    api.get('/jobs/meta-analysis/available-models')
      .then(r => {
        const list = r.data?.models || []
        if (list.length) {
          _cache = list
          setRaw(list)
        }
      })
      .catch(() => {})
  }, [])

  const modelNames = raw.length ? raw : [defaultModel]
  const models = modelNames.map(m => ({ value: m, label: m }))
  const resolvedDefault = modelNames.includes(defaultModel) ? defaultModel : modelNames[0]

  return { models, raw: modelNames, defaultModel: resolvedDefault }
}
