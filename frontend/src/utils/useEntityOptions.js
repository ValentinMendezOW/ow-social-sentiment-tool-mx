import { useState, useEffect, useMemo } from 'react'
import api from '../api/client'

/**
 * Build entity options: prefer project-configured entities (target + competitors),
 * fall back to discovering entities from analysis data via /drilldown-entities.
 *
 * @param {object} project - Project object with target_company, competitors
 * @param {number|string} runId - Current analysis run ID
 * @returns {string[]} Ordered list of entity names
 */
export default function useEntityOptions(project, runId) {
  const [discoveredEntities, setDiscoveredEntities] = useState([])

  // Entities from project config
  const configuredEntities = useMemo(() => {
    if (!project) return []
    const opts = []
    if (project.target_company) opts.push(project.target_company)
    if (project.competitors) {
      const comps = typeof project.competitors === 'string'
        ? project.competitors.split(',').map(s => s.trim()).filter(Boolean)
        : Array.isArray(project.competitors) ? project.competitors : []
      comps.forEach(c => { if (!opts.includes(c)) opts.push(c) })
    }
    return opts
  }, [project])

  // Discover from data when project has no entities configured
  useEffect(() => {
    if (configuredEntities.length > 0 || !runId) {
      setDiscoveredEntities([])
      return
    }
    api.get('/analysis/drilldown-entities', { params: { run_id: runId } })
      .then(r => {
        const names = (r.data || []).map(e => e.name).filter(Boolean)
        setDiscoveredEntities(names)
      })
      .catch(() => setDiscoveredEntities([]))
  }, [configuredEntities.length, runId])

  return configuredEntities.length > 0 ? configuredEntities : discoveredEntities
}
