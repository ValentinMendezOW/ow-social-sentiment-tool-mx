const PREFERRED_RUN_NAME = 'LLM Reddit Run'

function runTimestamp(run) {
  return new Date(run?.completed_at || run?.started_at || 0).getTime()
}

export function sortCompletedRuns(runs = []) {
  return (Array.isArray(runs) ? runs : [])
    .filter(run => run.status === 'done')
    .sort((a, b) => runTimestamp(b) - runTimestamp(a))
}

export function isHeuristicRun(run) {
  const name = String(run?.name || '').toLowerCase()
  return (
    name.includes('heuristic') ||
    run?.capabilities?.method === 'heuristic' ||
    (run?.steps || []).includes('heuristic_sentiment')
  )
}

export function findPreferredDefaultRun(runs = []) {
  const completed = sortCompletedRuns(runs)
  const preferredName = PREFERRED_RUN_NAME.toLowerCase()
  return (
    completed.find(run => !isHeuristicRun(run) && String(run.name || '').toLowerCase().startsWith(preferredName)) ||
    completed.find(run => !isHeuristicRun(run)) ||
    completed[0] ||
    null
  )
}

export function pickDefaultRun(runs = [], savedRunId = null) {
  const completed = sortCompletedRuns(runs)
  const saved = savedRunId ? completed.find(run => run.id === Number(savedRunId)) : null
  const preferred = findPreferredDefaultRun(completed)

  if (!saved) return preferred
  if (preferred && isHeuristicRun(saved)) return preferred
  if (preferred && runTimestamp(preferred) > runTimestamp(saved)) return preferred
  return saved
}
