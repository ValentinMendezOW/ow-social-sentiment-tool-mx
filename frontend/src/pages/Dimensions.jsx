import { useEffect, useState, useMemo, useCallback } from 'react'
import { Card, Spin, Select, Empty, Space, Typography, Table, Tag, Tooltip, Radio,
  Drawer, Divider, List, Collapse, Button, Input, Slider, Checkbox, Switch, Modal } from 'antd'
import { useOutletContext } from 'react-router-dom'
import { LinkOutlined, SendOutlined, HistoryOutlined, InfoCircleOutlined,
  BulbOutlined, SearchOutlined, SortAscendingOutlined, ReloadOutlined, ExpandOutlined } from '@ant-design/icons'
import ReactMarkdown from 'react-markdown'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'
import VerifiedQuoteRenderer from '../utils/VerifiedQuoteRenderer'
import useAvailableModels from '../utils/useAvailableModels'

const { Text, Title } = Typography

// Sentiment color helpers
function sentColor(avg) {
  if (avg > 0.3) return '#52c41a'
  if (avg > 0.1) return '#a0d911'
  if (avg > -0.1) return '#999'
  if (avg > -0.3) return '#faad14'
  return '#f5222d'
}
function sentBg(avg) {
  if (avg > 0.3) return '#f6ffed'
  if (avg > 0.1) return '#fcffe6'
  if (avg > -0.1) return '#fafafa'
  if (avg > -0.3) return '#fffbe6'
  return '#fff1f0'
}
function pctColor(pct, type) {
  if (type === 'positive') {
    if (pct >= 50) return '#52c41a'
    if (pct >= 30) return '#a0d911'
    return '#999'
  }
  if (pct >= 40) return '#f5222d'
  if (pct >= 20) return '#faad14'
  return '#999'
}

// MODEL_OPTIONS populated dynamically from backend
const round1 = v => Math.round(v * 10) / 10
// Strip [post:...] citation references from AI summary text
const stripCitations = s => s ? s.replace(/\s*\[post:[^\]]*\]/g, '').trim() : ''

export default function Dimensions() {
  const { projectId, runId, project } = useOutletContext()
  const { models: MODEL_OPTIONS, defaultModel: defaultAIModel } = useAvailableModels('gpt-5.4-mini')
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState(null)
  const [metric, setMetric] = useState('avg')  // avg | pct_positive | pct_negative

  // Threshold filter
  const [thresholdEnabled, setThresholdEnabled] = useState(false)
  const [threshold, setThreshold] = useState(0.2)

  // Drill-down drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerDim, setDrawerDim] = useState(null)
  const [drawerEntity, setDrawerEntity] = useState(null)
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [drawerItems, setDrawerItems] = useState([])
  const [drawerTotal, setDrawerTotal] = useState(0)

  // Thread detail drawer (right)
  const [selectedThread, setSelectedThread] = useState(null)
  const [threadContent, setThreadContent] = useState(null)
  const [threadContentLoading, setThreadContentLoading] = useState(false)

  // Pre-loaded cell summaries (from meta-analysis)
  const [cellSummaries, setCellSummaries] = useState({})

  // Pre-loaded cell tags (from meta-analysis)
  const [cellTags, setCellTags] = useState({})

  // Drawer filters
  const [drawerSearch, setDrawerSearch] = useState('')
  const [drawerTagFilter, setDrawerTagFilter] = useState([])
  const [drawerMinRelevance, setDrawerMinRelevance] = useState(0)
  const [drawerSort, setDrawerSort] = useState('strongest') // strongest | high_low | low_high | weakest

  // Weighted average toggle
  const [useWeighted, setUseWeighted] = useState(false)

  // % mode: include or exclude neutral in denominator
  const [pctExclNeutral, setPctExclNeutral] = useState(false)

  // AI Q&A
  const [chatQuestion, setChatQuestion] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [chatResult, setChatResult] = useState(null)
  const [chatModel, setChatModel] = useState('gpt-5.4-mini')
  const [history, setHistory] = useState([])
  const [historyOpen, setHistoryOpen] = useState(false)

  // Cell-scoped AI Q&A (drawer)
  const [cellChatQuestion, setCellChatQuestion] = useState('')
  const [cellChatLoading, setCellChatLoading] = useState(false)
  const [cellChatResult, setCellChatResult] = useState(null)
  const [cellChatModel, setCellChatModel] = useState('gpt-5.4-mini')
  const [cellChatHistory, setCellChatHistory] = useState([])
  const [cellHistoryOpen, setCellHistoryOpen] = useState(false)

  // Tag pre-filter for AI chat
  const [availableTags, setAvailableTags] = useState([])
  const [chatTagIds, setChatTagIds] = useState([])
  const [cellChatTagIds, setCellChatTagIds] = useState([])
  const [chatRequestQuotes, setChatRequestQuotes] = useState(false)
  const [cellChatRequestQuotes, setCellChatRequestQuotes] = useState(false)

  // Expand Q&A modal
  const [expandedQA, setExpandedQA] = useState(null)

  // Expanded summary sections
  const [expandedSections, setExpandedSections] = useState({})

  // Pairwise entity comparison
  const [pairDim, setPairDim] = useState(null)
  const [pairA, setPairA] = useState(null)
  const [pairB, setPairB] = useState(null)
  const [pairPrompt, setPairPrompt] = useState('')
  const [pairModel, setPairModel] = useState('gpt-5.4-mini')
  const [pairLoading, setPairLoading] = useState(false)
  const [pairComparisons, setPairComparisons] = useState([]) // all persisted comparisons
  const [pairHistoryOpen, setPairHistoryOpen] = useState(false)

  useEffect(() => {
    const modelValues = MODEL_OPTIONS.map(m => m.value)
    if (!modelValues.length) return
    if (!modelValues.includes(chatModel)) setChatModel(modelValues[0])
    if (!modelValues.includes(cellChatModel)) setCellChatModel(modelValues[0])
    if (!modelValues.includes(pairModel)) setPairModel(modelValues[0])
  }, [MODEL_OPTIONS, chatModel, cellChatModel, pairModel])

  const targetCompany = project?.target_company || ''

  useEffect(() => {
    if (!selectedThread?.source_url || !projectId) { setThreadContent(null); return }
    setThreadContentLoading(true)
    api.get('/analysis/thread-content', { params: { source_url: selectedThread.source_url, project_id: projectId } })
      .then(r => setThreadContent(r.data))
      .catch(() => setThreadContent(null))
      .finally(() => setThreadContentLoading(false))
  }, [selectedThread?.source_url, projectId])

  // Fetch summary + pre-loaded cell summaries
  useEffect(() => {
    if (!runId) return
    setLoading(true)
    api.get('/analysis/dimension-summary', { params: { run_id: runId, project_id: projectId } })
      .then(r => setData(r.data))
      .catch(() => setData(null))
      .finally(() => setLoading(false))
    // Load pre-analyzed cell summaries
    api.get('/jobs/meta-analysis/dimension-cells', { params: { run_id: runId } })
      .then(r => {
        const map = {}
        for (const c of (r.data?.cells || [])) {
          map[`${c.dimension}|||${c.entity}`] = c
        }
        setCellSummaries(map)
      })
      .catch(() => setCellSummaries({}))
    // Load pre-analyzed cell tags
    api.get('/jobs/meta-analysis/dimension-cell-tags', { params: { run_id: runId } })
      .then(r => {
        const map = {}
        for (const c of (r.data?.cells || [])) {
          map[`${c.dimension}|||${c.entity}`] = c
        }
        setCellTags(map)
      })
      .catch(() => setCellTags({}))
  }, [runId, projectId])

  // Fetch chat history
  useEffect(() => {
    if (!projectId || !runId) return
    api.get('/analysis/dimension-chat-history', { params: { project_id: projectId, run_id: runId } })
      .then(r => setHistory(Array.isArray(r.data) ? r.data : []))
      .catch(() => {})
  }, [projectId, runId])

  // Fetch available tags for project
  useEffect(() => {
    if (!projectId) { setAvailableTags([]); return }
    api.get(`/tags/${projectId}`)
      .then(r => setAvailableTags((Array.isArray(r.data) ? r.data : []).filter(t => t.total_matched > 0)))
      .catch(() => setAvailableTags([]))
  }, [projectId])

  // Open drill-down
  const openDrilldown = useCallback((dimName, entity) => {
    setDrawerDim(dimName)
    setDrawerEntity(entity || null)
    setDrawerOpen(true)
    setDrawerLoading(true)
    setDrawerItems([])
    setDrawerSearch('')
    setDrawerTagFilter([])
    setDrawerMinRelevance(0)
    setDrawerSort('strongest')
    setCellChatQuestion('')
    setCellChatResult(null)
    setCellChatHistory([])
    setExpandedSections({})
    const params = { run_id: runId, dimension: dimName, limit: 200 }
    if (entity) params.entity = entity
    api.get('/analysis/dimension-threads', { params })
      .then(r => { setDrawerItems(r.data.items || []); setDrawerTotal(r.data.total || 0) })
      .catch(() => { setDrawerItems([]); setDrawerTotal(0) })
      .finally(() => setDrawerLoading(false))
    // Load cell chat history
    if (entity && runId) {
      api.get('/analysis/dimension-cell-chat-history', {
        params: { project_id: projectId, run_id: runId, dimension: dimName, entity }
      }).then(r => setCellChatHistory(Array.isArray(r.data) ? r.data : []))
        .catch(() => setCellChatHistory([]))
    }
  }, [runId, projectId])

  // Get tags for current drawer cell
  const drawerCellTags = useMemo(() => {
    if (!drawerDim || !drawerEntity) return null
    return cellTags[`${drawerDim}|||${drawerEntity}`] || null
  }, [cellTags, drawerDim, drawerEntity])

  // Available tags for the current drawer cell
  const drawerAvailableTags = useMemo(() => {
    return drawerCellTags?.all_tags || []
  }, [drawerCellTags])

  // Filtered drawer items
  const filteredDrawerItems = useMemo(() => {
    let items = drawerItems
    // Relevance filter (minimum |score|)
    if (drawerMinRelevance > 0 && drawerEntity) {
      items = items.filter(it => {
        const sc = it.entity_scores?.[drawerEntity]
        return sc != null && Math.abs(sc) >= drawerMinRelevance
      })
    }
    // Text search
    const q = drawerSearch.trim().toLowerCase()
    if (q) {
      items = items.filter(it =>
        (it.evidence || '').toLowerCase().includes(q) ||
        (it.source_url || '').toLowerCase().includes(q)
      )
    }
    // Tag filter
    if (drawerTagFilter.length > 0 && drawerCellTags?.thread_tags) {
      items = items.filter(it => {
        const urlId = (it.source_url || '').replace(/\/$/, '').split('/').pop()
        const tags = drawerCellTags.thread_tags[urlId] || []
        return drawerTagFilter.some(t => tags.includes(t))
      })
    }
    // Sort by selected mode
    if (drawerEntity) {
      items = [...items].sort((a, b) => {
        const scA = a.entity_scores?.[drawerEntity] ?? 0
        const scB = b.entity_scores?.[drawerEntity] ?? 0
        if (drawerSort === 'high_low') return scB - scA          // most positive first
        if (drawerSort === 'low_high') return scA - scB          // most negative first
        if (drawerSort === 'weakest') return Math.abs(scA) - Math.abs(scB) // lowest |score| first
        return Math.abs(scB) - Math.abs(scA)                     // strongest (highest |score|) first
      })
    }
    return items
  }, [drawerItems, drawerSearch, drawerTagFilter, drawerCellTags, drawerMinRelevance, drawerEntity, drawerSort])

  // Get cell summary for current drawer
  const drawerCellSummary = useMemo(() => {
    if (!drawerDim || !drawerEntity) return null
    return cellSummaries[`${drawerDim}|||${drawerEntity}`] || null
  }, [cellSummaries, drawerDim, drawerEntity])

  // AI Chat submit
  const handleChatSubmit = async () => {
    if (!chatQuestion.trim() || !runId) return
    setChatLoading(true)
    setChatResult(null)
    try {
      const r = await api.post('/analysis/dimension-chat', {
        project_id: projectId, run_id: runId, question: chatQuestion,
        tag_ids: chatTagIds.length ? chatTagIds : null,
        request_quotes: chatRequestQuotes,
        model: chatModel,
      }, { timeout: 120000 })
      setChatResult(r.data)
      api.get('/analysis/dimension-chat-history', { params: { project_id: projectId, run_id: runId } })
        .then(r => setHistory(Array.isArray(r.data) ? r.data : []))
        .catch(() => {})
    } catch { setChatResult({ error: 'Failed to get answer' }) }
    finally { setChatLoading(false) }
  }

  // Cell-scoped AI Chat submit
  const handleCellChatSubmit = async () => {
    if (!cellChatQuestion.trim() || !runId || !drawerDim || !drawerEntity) return
    setCellChatLoading(true)
    setCellChatResult(null)
    try {
      const r = await api.post('/analysis/dimension-cell-chat', {
        project_id: projectId, run_id: runId,
        dimension: drawerDim, entity: drawerEntity,
        question: cellChatQuestion,
        tag_ids: cellChatTagIds.length ? cellChatTagIds : null,
        request_quotes: cellChatRequestQuotes,
        model: cellChatModel,
      }, { timeout: 120000 })
      setCellChatResult(r.data)
      api.get('/analysis/dimension-cell-chat-history', {
        params: { project_id: projectId, run_id: runId, dimension: drawerDim, entity: drawerEntity }
      }).then(r => setCellChatHistory(Array.isArray(r.data) ? r.data : []))
        .catch(() => {})
    } catch { setCellChatResult({ error: 'Failed to get answer' }) }
    finally { setCellChatLoading(false) }
  }

  // Load pre-run pair comparisons
  useEffect(() => {
    if (!runId) { setPairComparisons([]); return }
    api.get('/analysis/dimension-pair-comparisons', { params: { run_id: runId } })
      .then(r => setPairComparisons(r.data?.comparisons || []))
      .catch(() => setPairComparisons([]))
  }, [runId])

  // Pairwise entity comparison submit
  const handlePairCompare = async (force = false) => {
    if (!pairDim || !pairA || !pairB || !runId) return
    setPairLoading(true)
    try {
      const r = await api.post('/analysis/dimension-pair-compare', {
        project_id: projectId, run_id: runId,
        dimension: pairDim, entity_a: pairA, entity_b: pairB,
        prompt: pairPrompt, model: pairModel, force,
      }, { timeout: 120000 })
      const result = r.data
      // Update or add to comparisons list
      setPairComparisons(prev => {
        const key = result.key
        const idx = prev.findIndex(c => c.key === key)
        if (idx >= 0) { const n = [...prev]; n[idx] = result; return n }
        return [result, ...prev]
      })
    } catch { /* ignore */ }
    finally { setPairLoading(false) }
  }

  // Filter comparisons for current dimension/entity selection
  const filteredComparisons = useMemo(() => {
    let list = pairComparisons
    if (pairDim) list = list.filter(c => c.dimension === pairDim)
    if (pairA) list = list.filter(c => c.entity_a === pairA || c.entity_b === pairA)
    if (pairB) list = list.filter(c => c.entity_a === pairB || c.entity_b === pairB)
    return list
  }, [pairComparisons, pairDim, pairA, pairB])

  // Heatmap matrix table
  const columns = useMemo(() => {
    if (!data) return []
    const entities = data.entities || []
    const cols = [
      {
        title: 'Dimension',
        dataIndex: 'name',
        width: 180,
        fixed: 'left',
        render: (name, row) => (
          <a onClick={() => openDrilldown(name, null)} style={{ fontWeight: 600 }}>
            {name}
            <Text type="secondary" style={{ marginLeft: 8, fontSize: 12 }}>({row.threads})</Text>
          </a>
        ),
      },
    ]
    for (const ent of entities) {
      const isTarget = ent === targetCompany || ent === data.target_company
      cols.push({
        title: (
          <Text ellipsis style={{ maxWidth: 100, color: isTarget ? '#d43d3d' : undefined, fontWeight: isTarget ? 700 : 600 }}>
            {ent}
          </Text>
        ),
        width: 120,
        align: 'center',
        render: (_, row) => {
          const stats = row.entities?.[ent]
          if (!stats) return <Text type="secondary">-</Text>
          // Recalculate % positive / % negative using threshold cutoff
          const scores = stats.scores || []
          const n = stats.count || scores.length
          const cutoff = thresholdEnabled ? threshold : 0
          const posCount = scores.filter(s => s > cutoff).length
          const negCount = scores.filter(s => s < -cutoff).length
          const pctDenom = pctExclNeutral ? (posCount + negCount || 1) : (n || 1)
          const pctPos = round1(100 * posCount / pctDenom)
          const pctNeg = round1(100 * negCount / pctDenom)
          // Weighted avg: weight by |score|
          const avg = useWeighted
            ? (() => { const wt = scores.reduce((s, v) => s + Math.abs(v), 0); return wt ? scores.reduce((s, v) => s + v * Math.abs(v), 0) / wt : 0 })()
            : stats.avg
          let val, display
          if (metric === 'avg') {
            val = avg
            display = val.toFixed(2)
          } else if (metric === 'pct_positive') {
            val = pctPos
            display = `${val.toFixed(0)}%`
          } else {
            val = pctNeg
            display = `${val.toFixed(0)}%`
          }
          const bg = metric === 'avg' ? sentBg(val)
            : metric === 'pct_positive' ? (val >= 40 ? '#f6ffed' : val >= 20 ? '#fcffe6' : '#fafafa')
            : (val >= 40 ? '#fff1f0' : val >= 20 ? '#fffbe6' : '#fafafa')
          const color = metric === 'avg' ? sentColor(val)
            : pctColor(val, metric === 'pct_positive' ? 'positive' : 'negative')
          return (
            <Tooltip title={`${useWeighted ? 'Wtd' : 'Avg'}: ${avg.toFixed(2)} | +${pctPos.toFixed(0)}% / -${pctNeg.toFixed(0)}% (cutoff \u00b1${cutoff}) | n=${n}`}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 3 }}>
                <a onClick={() => openDrilldown(row.name, ent)}
                  style={{ padding: '4px 6px', borderRadius: 4, background: bg, color, fontWeight: 600 }}>
                  {display}
                </a>
                <span style={{ fontSize: 9, color: '#999' }}>n={n}</span>
              </div>
            </Tooltip>
          )
        },
        sorter: (a, b) => {
          if (metric === 'avg') return (a.entities?.[ent]?.avg ?? -999) - (b.entities?.[ent]?.avg ?? -999)
          const scA = a.entities?.[ent]?.scores || [], scB = b.entities?.[ent]?.scores || []
          const nA = scA.length || 1, nB = scB.length || 1
          const cutoff = thresholdEnabled ? threshold : 0
          if (metric === 'pct_positive') {
            const scAp = scA.filter(s => s > cutoff).length, scBp = scB.filter(s => s > cutoff).length
            const dA = pctExclNeutral ? (scAp + scA.filter(s => s < -cutoff).length || 1) : nA
            const dB = pctExclNeutral ? (scBp + scB.filter(s => s < -cutoff).length || 1) : nB
            return (scAp / dA) - (scBp / dB)
          }
          const scAn = scA.filter(s => s < -cutoff).length, scBn = scB.filter(s => s < -cutoff).length
          const dA = pctExclNeutral ? (scA.filter(s => s > cutoff).length + scAn || 1) : nA
          const dB = pctExclNeutral ? (scB.filter(s => s > cutoff).length + scBn || 1) : nB
          return (scAn / dA) - (scBn / dB)
        },
      })
    }
    return cols
  }, [data, metric, openDrilldown, thresholdEnabled, threshold, targetCompany, useWeighted, pctExclNeutral])

  // Entity ranking table
  const entityRankingData = useMemo(() => {
    if (!data?.dimensions || !data?.entities) return []
    return data.entities.map(ent => {
      const dimScores = {}
      let totalWeighted = 0, totalCount = 0
      let totalWtNum = 0, totalWtDen = 0
      for (const dim of data.dimensions) {
        const s = dim.entities?.[ent]
        if (s) {
          dimScores[dim.name] = s
          totalWeighted += s.avg * s.count
          totalCount += s.count
          // For weighted avg across dims
          const sc = s.scores || []
          for (const v of sc) {
            totalWtNum += v * Math.abs(v)
            totalWtDen += Math.abs(v)
          }
        }
      }
      const simpleAvg = totalCount ? round3(totalWeighted / totalCount) : 0
      const wtdAvg = totalWtDen ? round3(totalWtNum / totalWtDen) : 0
      return {
        entity: ent,
        isTarget: ent === targetCompany || ent === data.target_company,
        overall_avg: useWeighted ? wtdAvg : simpleAvg,
        total_mentions: totalCount,
        dim_scores: dimScores,
      }
    }).sort((a, b) => b.overall_avg - a.overall_avg)
  }, [data, targetCompany, useWeighted])

  // Dimension highlights
  const dimHighlights = useMemo(() => {
    if (!data?.dimensions) return []
    return data.dimensions.map(d => {
      const entList = Object.entries(d.entities || {}).filter(([, s]) => s.count > 0)
      entList.sort((a, b) => b[1].avg - a[1].avg)
      return {
        name: d.name,
        best: entList[0] ? { entity: entList[0][0], avg: entList[0][1].avg } : null,
        worst: entList[entList.length - 1] ? { entity: entList[entList.length - 1][0], avg: entList[entList.length - 1][1].avg } : null,
      }
    })
  }, [data])

  if (!runId) return <Empty description="Select an analysis run" />

  return (
    <div style={{ display: 'flex', gap: 16, height: '100%' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <Title level={4} style={{ marginBottom: 0 }}>Dimension Analysis</Title>
          <ExportHtmlButton page="dimensions" params={{ run_id: runId, project_id: projectId }} />
        </div>

        {loading ? <Spin size="large" style={{ display: 'block', margin: '60px auto' }} /> : !data?.dimensions?.length ? (
          <Empty description="No dimension data for this run" />
        ) : (
          <>
            {/* Controls */}
            <Space wrap style={{ marginBottom: 16 }}>
              <Text strong>Metric:</Text>
              <Radio.Group value={metric} onChange={e => setMetric(e.target.value)} buttonStyle="solid" size="small">
                <Radio.Button value="avg">Avg Sentiment</Radio.Button>
                <Radio.Button value="pct_positive">% Positive</Radio.Button>
                <Radio.Button value="pct_negative">% Negative</Radio.Button>
              </Radio.Group>
              <Divider type="vertical" />
              <Checkbox checked={thresholdEnabled} onChange={e => setThresholdEnabled(e.target.checked)}>
                <Text style={{ fontSize: 12 }}>Sentiment cutoff</Text>
              </Checkbox>
              {thresholdEnabled && (
                <Space size={4}>
                  <Text type="secondary" style={{ fontSize: 11 }}>±</Text>
                  <Slider min={0.05} max={0.5} step={0.05} value={threshold}
                    onChange={setThreshold} style={{ width: 100, margin: 0 }} />
                  <Text type="secondary" style={{ fontSize: 11 }}>{threshold.toFixed(2)}</Text>
                </Space>
              )}              <Divider type="vertical" />
              <Tooltip title="Weight averages by confidence (|score|) — stronger opinions count more">
                <Space size={4}>
                  <Switch size="small" checked={useWeighted} onChange={setUseWeighted} />
                  <Text style={{ fontSize: 12 }}>Weighted avg</Text>
                </Space>
              </Tooltip>              <Divider type="vertical" />
              <Tooltip title="When on, % Positive + % Negative = 100% (excludes neutral). When off, includes neutral in denominator.">
                <Space size={4}>
                  <Switch size="small" checked={pctExclNeutral} onChange={setPctExclNeutral} />
                  <Text style={{ fontSize: 12 }}>Excl. neutral</Text>
                </Space>
              </Tooltip>              <Divider type="vertical" />
              <Text type="secondary" style={{ fontSize: 12 }}>
                {data.total_threads} threads · {data.entities.length} entities · {data.dimensions.length} dimensions
              </Text>
            </Space>

            {/* Heatmap matrix */}
            <Card size="small" title="Dimension × Entity Matrix" style={{ marginBottom: 16 }}>
              <Table
                dataSource={data.dimensions}
                columns={columns}
                rowKey="name"
                size="small"
                pagination={false}
                scroll={{ x: 180 + data.entities.length * 120 }}
              />
            </Card>

            {/* Pairwise Entity Comparison within a Dimension */}
            <Card size="small" title="Entity Pair Comparison" style={{ marginBottom: 16 }}
              extra={<Space size={4}>
                <Select size="small" value={pairModel} onChange={setPairModel} style={{ width: 120 }}
                  options={MODEL_OPTIONS} />
                {pairComparisons.length > 0 && (
                  <Button size="small" icon={<HistoryOutlined />} onClick={() => setPairHistoryOpen(true)}>
                    {pairComparisons.length} comparison{pairComparisons.length !== 1 ? 's' : ''}
                  </Button>
                )}
              </Space>}>
              {/* Controls row */}
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <div>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 2 }}>Dimension</Text>
                  <Select size="small" value={pairDim} onChange={v => setPairDim(v)} placeholder="Select dimension"
                    style={{ width: 180 }}
                    options={(data?.dimensions || []).map(d => ({ value: d.name, label: d.name }))}
                    showSearch allowClear />
                </div>
                <div>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 2 }}>Entity A</Text>
                  <Select size="small" value={pairA} onChange={v => setPairA(v)} placeholder="Entity A"
                    style={{ width: 160 }}
                    options={(data?.entities || []).filter(e => e !== pairB).map(e => ({ value: e, label: e }))}
                    showSearch allowClear />
                </div>
                <Text style={{ fontSize: 16, color: '#999', paddingBottom: 2 }}>vs</Text>
                <div>
                  <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 2 }}>Entity B</Text>
                  <Select size="small" value={pairB} onChange={v => setPairB(v)} placeholder="Entity B"
                    style={{ width: 160 }}
                    options={(data?.entities || []).filter(e => e !== pairA).map(e => ({ value: e, label: e }))}
                    showSearch allowClear />
                </div>
                <Button type="primary" size="small" loading={pairLoading}
                  disabled={!pairDim || !pairA || !pairB}
                  onClick={() => handlePairCompare(false)}>Compare</Button>
              </div>
              <div style={{ marginTop: 8 }}>
                <Input.TextArea value={pairPrompt} onChange={e => setPairPrompt(e.target.value)}
                  placeholder="(Optional) Custom comparison prompt..."
                  autoSize={{ minRows: 1, maxRows: 3 }} size="small" />
              </div>

              {/* Comparison results — collapsible boxes */}
              {filteredComparisons.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <Collapse size="small"
                    defaultActiveKey={filteredComparisons.length <= 3 ? filteredComparisons.map(c => c.key) : [filteredComparisons[0]?.key]}
                    items={filteredComparisons.map(comp => {
                      const promptSnippet = comp.custom_prompt ? ` — ${comp.custom_prompt}` : ''
                      return {
                        key: comp.key,
                        label: (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                            <span style={{ flex: 1, minWidth: 0 }}>
                              <Tag color="blue" style={{ fontSize: 11 }}>{comp.dimension}</Tag>
                              <Text strong style={{ fontSize: 12 }}>{comp.entity_a}</Text>
                              <Text type="secondary" style={{ fontSize: 11, margin: '0 4px' }}>vs</Text>
                              <Text strong style={{ fontSize: 12 }}>{comp.entity_b}</Text>
                              {promptSnippet && <Text type="secondary" style={{ fontSize: 10, display: 'inline' }}>{promptSnippet}</Text>}
                            </span>
                            <Space size={4}>
                              {comp.cached && <Tag style={{ fontSize: 9 }}>cached</Tag>}
                              {comp.batch && <Tag color="purple" style={{ fontSize: 9 }}>pre-run</Tag>}
                              <Text type="secondary" style={{ fontSize: 10 }}>{comp.created_at?.slice(0, 10)}</Text>
                            </Space>
                          </div>
                        ),
                        extra: (
                          <Button size="small" icon={<ReloadOutlined />} type="text"
                            onClick={e => {
                              e.stopPropagation()
                              setPairDim(comp.dimension)
                              setPairA(comp.entity_a)
                              setPairB(comp.entity_b)
                              setPairPrompt(comp.custom_prompt || '')
                              setTimeout(() => handlePairCompare(true), 100)
                            }} />
                        ),
                        children: (
                          <div>
                            <Space style={{ marginBottom: 8 }} wrap>
                              <Tag>{comp.entity_a}: {comp.evidence_count_a} excerpts</Tag>
                              <Tag>{comp.entity_b}: {comp.evidence_count_b} excerpts</Tag>
                              <Tag color="blue">{comp.model}</Tag>
                            </Space>
                            <div className="md-content" style={{ fontSize: 13, lineHeight: '1.6' }}>
                              <ReactMarkdown>{comp.answer || ''}</ReactMarkdown>
                            </div>
                          </div>
                        ),
                      }
                    })}
                  />
                </div>
              )}
              {filteredComparisons.length === 0 && pairComparisons.length > 0 && (
                <div style={{ marginTop: 12, textAlign: 'center', color: '#999', fontSize: 12 }}>
                  No comparisons for current filter. Adjust dimension/entity selection or run a new comparison.
                </div>
              )}
              {pairComparisons.length === 0 && (
                <div style={{ marginTop: 12, textAlign: 'center', color: '#999', fontSize: 12 }}>
                  No comparisons yet. Select a dimension and two entities, or run "Dimension Pair Batch" in Config → Meta-Analysis.
                </div>
              )}
            </Card>

            {/* Entity ranking */}
            <Card size="small" title="Entity Overall Ranking" style={{ marginBottom: 16 }}>
              <Table
                dataSource={entityRankingData}
                rowKey="entity"
                size="small"
                pagination={false}
                columns={[
                  {
                    title: 'Entity', dataIndex: 'entity', width: 160, fixed: 'left',
                    render: (v, row) => (
                      <Text strong={row.isTarget} style={{ color: row.isTarget ? '#d43d3d' : undefined }}>{v}</Text>
                    ),
                    sorter: (a, b) => a.entity.localeCompare(b.entity),
                  },
                  {
                    title: 'Overall Avg', dataIndex: 'overall_avg', width: 110,
                    defaultSortOrder: 'descend',
                    render: v => <Text strong style={{ color: sentColor(v) }}>{v.toFixed(3)}</Text>,
                    sorter: (a, b) => a.overall_avg - b.overall_avg,
                  },
                  {
                    title: 'Mentions', dataIndex: 'total_mentions', width: 90,
                    sorter: (a, b) => a.total_mentions - b.total_mentions,
                  },
                  ...data.dimensions.map(dim => ({
                    title: dim.name, width: 120, align: 'center',
                    render: (_, row) => {
                      const s = row.dim_scores[dim.name]
                      if (!s) return '-'
                      const sc = s.scores || []
                      const cnt = s.count || sc.length || 1
                      const cutoff = thresholdEnabled ? threshold : 0
                      const pp = round1(100 * sc.filter(v => v > cutoff).length / cnt)
                      const pn = round1(100 * sc.filter(v => v < -cutoff).length / cnt)
                      const wtDen = sc.reduce((a, v) => a + Math.abs(v), 0)
                      const dimAvg = useWeighted && wtDen ? sc.reduce((a, v) => a + v * Math.abs(v), 0) / wtDen : s.avg
                      return (
                        <Tooltip title={`${useWeighted ? 'Wtd' : 'Avg'}: ${dimAvg.toFixed(2)} | +${pp.toFixed(0)}% / -${pn.toFixed(0)}% (\u00b1${cutoff}) | n=${cnt}`}>
                          <Tag color={dimAvg > 0.1 ? 'green' : dimAvg < -0.1 ? 'red' : 'default'}>
                            {dimAvg.toFixed(2)}
                          </Tag>
                        </Tooltip>
                      )
                    },
                    sorter: (a, b) => (a.dim_scores[dim.name]?.avg ?? -999) - (b.dim_scores[dim.name]?.avg ?? -999),
                  })),
                ]}
              />
            </Card>

            {/* Dimension highlights */}
            {dimHighlights.length > 0 && (
              <Card size="small" title="Dimension Highlights" style={{ marginBottom: 16 }}>
                <List
                  size="small"
                  dataSource={dimHighlights}
                  renderItem={item => (
                    <List.Item>
                      <Text strong style={{ width: 180, display: 'inline-block' }}>{item.name}</Text>
                      {item.best && (
                        <Tag color="green">Best: {item.best.entity} ({item.best.avg.toFixed(2)})</Tag>
                      )}
                      {item.worst && (
                        <Tag color="red">Worst: {item.worst.entity} ({item.worst.avg.toFixed(2)})</Tag>
                      )}
                    </List.Item>
                  )}
                />
              </Card>
            )}

            {/* AI Q&A Section */}
            <Card size="small" title="AI Dimension Analysis" style={{ marginBottom: 16 }}
              extra={<Space>
                {availableTags.length > 0 && (
                  <Select size="small" mode="multiple" allowClear
                    placeholder="Filter by tag"
                    value={chatTagIds} onChange={setChatTagIds}
                    style={{ minWidth: 140, maxWidth: 260, fontSize: 11 }}
                    maxTagCount={1} maxTagTextLength={12}
                    options={availableTags.map(t => ({ value: t.id, label: t.name }))} />
                )}
                <Select size="small" value={chatModel} onChange={setChatModel} style={{ width: 130 }}
                  options={MODEL_OPTIONS} />
                <Checkbox checked={chatRequestQuotes} onChange={e => setChatRequestQuotes(e.target.checked)}>
                  <Text style={{ fontSize: 11 }}>Verify quotes</Text>
                </Checkbox>
                {history.length > 0 && (
                  <Button size="small" icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)}>
                    History ({history.length})
                  </Button>
                )}
              </Space>}>
              <div style={{ display: 'flex', gap: 8 }}>
                <Input.TextArea value={chatQuestion} onChange={e => setChatQuestion(e.target.value)}
                  placeholder="Ask about dimensions, e.g. 'Which bank has the worst servicing reputation and why?'"
                  autoSize={{ minRows: 2, maxRows: 4 }} style={{ flex: 1 }}
                  onPressEnter={e => { if (!e.shiftKey) { e.preventDefault(); handleChatSubmit() } }} />
                <Button type="primary" icon={<SendOutlined />} loading={chatLoading}
                  onClick={handleChatSubmit} style={{ alignSelf: 'flex-end' }}>Ask</Button>
              </div>
              {chatResult && (
                <div style={{ marginTop: 12, padding: 12, background: '#fafafa', borderRadius: 6 }}>
                  {chatResult.error ? (
                    <Text type="danger">{chatResult.error}</Text>
                  ) : (
                    <>
                      {chatResult.interpretation?.description && (
                        <div style={{ marginBottom: 8 }}>
                          <Tag color="blue">Interpreted: {chatResult.interpretation.description}</Tag>
                          <Tag>{chatResult.excerpt_count} excerpts analyzed</Tag>
                        </div>
                      )}
                      <VerifiedQuoteRenderer text={chatResult.answer} />
                    </>
                  )}
                </div>
              )}
            </Card>
          </>
        )}
      </div>

      {/* Drill-down drawer (LEFT) */}
      <Drawer
        title={`${drawerDim || ''}${drawerEntity ? ` \u2014 ${drawerEntity}` : ''}`}
        open={drawerOpen}
        onClose={() => { setDrawerOpen(false); setDrawerDim(null); setDrawerEntity(null) }}
        placement="left"
        width={640}
      >
        {drawerLoading ? <Spin /> : (
          <>
            {/* AI Summary (collapsible) */}
            {drawerEntity && drawerCellSummary && (
              <Collapse
                size="small"
                style={{ marginBottom: 12 }}
                defaultActiveKey={['ai-summary']}
                items={[{
                  key: 'ai-summary',
                  label: <span><BulbOutlined style={{ color: '#d4a843', marginRight: 6 }} />AI Summary</span>,
                  children: (
                    <div>
                      <Space style={{ marginBottom: 8 }}>
                        <Tag color="green">+{drawerCellSummary.positive}</Tag>
                        <Tag color="red">-{drawerCellSummary.negative}</Tag>
                        <Tag>={drawerCellSummary.neutral}</Tag>
                        <Tag color="blue">n={drawerCellSummary.n}</Tag>
                      </Space>
                      {drawerCellSummary.positive_drivers && drawerCellSummary.positive_drivers !== 'N/A' && (
                        <div style={{ marginBottom: 6, cursor: 'pointer' }}
                          onClick={() => setExpandedSections(prev => ({ ...prev, positive: !prev.positive }))}>
                          <Text strong style={{ color: '#52c41a', fontSize: 11 }}>Positive: </Text>
                          {expandedSections.positive || stripCitations(drawerCellSummary.positive_drivers).length <= 150 ? (
                            <Text style={{ fontSize: 12 }}>{stripCitations(drawerCellSummary.positive_drivers)}</Text>
                          ) : (
                            <Text style={{ fontSize: 12 }}>
                              {stripCitations(drawerCellSummary.positive_drivers).slice(0, 150)}...
                              <a style={{ fontSize: 11, marginLeft: 4 }}>show more</a>
                            </Text>
                          )}
                        </div>
                      )}
                      {drawerCellSummary.negative_drivers && drawerCellSummary.negative_drivers !== 'N/A' && (
                        <div style={{ marginBottom: 6, cursor: 'pointer' }}
                          onClick={() => setExpandedSections(prev => ({ ...prev, negative: !prev.negative }))}>
                          <Text strong style={{ color: '#f5222d', fontSize: 11 }}>Negative: </Text>
                          {expandedSections.negative || stripCitations(drawerCellSummary.negative_drivers).length <= 150 ? (
                            <Text style={{ fontSize: 12 }}>{stripCitations(drawerCellSummary.negative_drivers)}</Text>
                          ) : (
                            <Text style={{ fontSize: 12 }}>
                              {stripCitations(drawerCellSummary.negative_drivers).slice(0, 150)}...
                              <a style={{ fontSize: 11, marginLeft: 4 }}>show more</a>
                            </Text>
                          )}
                        </div>
                      )}
                      {drawerCellSummary.pattern && drawerCellSummary.pattern !== 'N/A' && (
                        <div style={{ cursor: 'pointer' }}
                          onClick={() => setExpandedSections(prev => ({ ...prev, pattern: !prev.pattern }))}>
                          <Text strong style={{ color: '#1890ff', fontSize: 11 }}>Pattern: </Text>
                          {expandedSections.pattern || stripCitations(drawerCellSummary.pattern).length <= 150 ? (
                            <Text style={{ fontSize: 12 }}>{stripCitations(drawerCellSummary.pattern)}</Text>
                          ) : (
                            <Text style={{ fontSize: 12 }}>
                              {stripCitations(drawerCellSummary.pattern).slice(0, 150)}...
                              <a style={{ fontSize: 11, marginLeft: 4 }}>show more</a>
                            </Text>
                          )}
                        </div>
                      )}
                    </div>
                  ),
                }]}
              />
            )}

            {/* Cell-scoped Ask AI */}
            {drawerEntity && (
              <Collapse
                size="small"
                style={{ marginBottom: 12 }}
                items={[{
                  key: 'cell-ai',
                  label: <span><SendOutlined style={{ marginRight: 6 }} />Ask AI about {drawerEntity} × {drawerDim}</span>,
                  extra: cellChatHistory.length > 0 ? (
                    <Button size="small" type="text" icon={<HistoryOutlined />}
                      onClick={e => { e.stopPropagation(); setCellHistoryOpen(true) }}>
                      {cellChatHistory.length}
                    </Button>
                  ) : null,
                  children: (
                    <div>
                      {availableTags.length > 0 && (
                        <div style={{ marginBottom: 8 }}>
                          <Select size="small" mode="multiple" allowClear
                            placeholder="Filter by tag"
                            value={cellChatTagIds} onChange={setCellChatTagIds}
                            style={{ width: '100%', fontSize: 11 }}
                            maxTagCount={2} maxTagTextLength={12}
                            options={availableTags.map(t => ({ value: t.id, label: t.name }))} />
                        </div>
                      )}
                      <div style={{ marginBottom: 8 }}>
                        <Checkbox checked={cellChatRequestQuotes} onChange={e => setCellChatRequestQuotes(e.target.checked)}>
                          <span style={{ fontSize: 11 }}>Verify quotes</span>
                        </Checkbox>
                      </div>
                      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                        <Input.TextArea
                          value={cellChatQuestion}
                          onChange={e => setCellChatQuestion(e.target.value)}
                          placeholder={`e.g. "What are the main complaints about ${drawerEntity} for ${drawerDim}?"`}
                          autoSize={{ minRows: 2, maxRows: 4 }}
                          style={{ flex: 1, fontSize: 12 }}
                          onPressEnter={e => { if (!e.shiftKey) { e.preventDefault(); handleCellChatSubmit() } }}
                        />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4/*, alignSelf: 'flex-end'*/ }}>
                          <Select size="small" value={cellChatModel} onChange={setCellChatModel}
                            style={{ width: 120, fontSize: 11 }}
                            options={MODEL_OPTIONS} />
                          <Button type="primary" size="small" icon={<SendOutlined />}
                            loading={cellChatLoading} onClick={handleCellChatSubmit}>Ask</Button>
                        </div>
                      </div>
                      {cellChatResult && (
                        <div style={{ padding: 10, background: '#fafafa', borderRadius: 6, fontSize: 12 }}>
                          {cellChatResult.error ? (
                            <Text type="danger">{cellChatResult.error}</Text>
                          ) : (
                            <>
                              {cellChatResult.excerpt_count != null && (
                                <Tag style={{ marginBottom: 8, fontSize: 10 }}>{cellChatResult.excerpt_count} excerpts analyzed</Tag>
                              )}
                              <VerifiedQuoteRenderer text={cellChatResult.answer} />
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ),
                }]}
              />
            )}

            {/* Search + Tag filters */}
            <Input
              placeholder="Search evidence..."
              prefix={<SearchOutlined style={{ color: '#bbb' }} />}
              value={drawerSearch}
              onChange={e => setDrawerSearch(e.target.value)}
              allowClear
              size="small"
              style={{ marginBottom: 8 }}
            />
            {drawerAvailableTags.length > 0 ? (
              <div style={{ marginBottom: 10 }}>
                <Text type="secondary" style={{ fontSize: 10, marginRight: 6 }}>Tags:</Text>
                {drawerAvailableTags.map(t => (
                  <Tag.CheckableTag
                    key={t}
                    checked={drawerTagFilter.includes(t)}
                    onChange={checked => {
                      setDrawerTagFilter(prev =>
                        checked ? [...prev, t] : prev.filter(x => x !== t)
                      )
                    }}
                    style={{ fontSize: 11, marginBottom: 4 }}
                  >
                    {t}
                  </Tag.CheckableTag>
                ))}
                {drawerTagFilter.length > 0 && (
                  <a onClick={() => setDrawerTagFilter([])} style={{ fontSize: 10, marginLeft: 4 }}>clear</a>
                )}
              </div>
            ) : drawerEntity && (
              <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 8 }}>
                No tags yet — run "Generate Dimension Tags" in Config → Meta-Analysis
              </Text>
            )}

            {/* Relevance threshold + sort */}
            {drawerEntity && (
              <div style={{ marginBottom: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Text type="secondary" style={{ fontSize: 10 }}>Min |score|:</Text>
                <Slider min={0} max={1} step={0.1} value={drawerMinRelevance}
                  onChange={setDrawerMinRelevance} style={{ width: 90, margin: 0 }}
                  tooltip={{ formatter: v => v.toFixed(1) }} />
                <Text type="secondary" style={{ fontSize: 10 }}>{drawerMinRelevance.toFixed(1)}</Text>
                <Divider type="vertical" style={{ margin: 0 }} />
                <Select size="small" value={drawerSort} onChange={setDrawerSort}
                  style={{ width: 130, fontSize: 10 }}
                  options={[
                    { value: 'strongest', label: '↕ Strongest first' },
                    { value: 'high_low', label: '↓ High to low' },
                    { value: 'low_high', label: '↑ Low to high' },
                    { value: 'weakest', label: '↕ Weakest first' },
                  ]} />
              </div>
            )}

            <Text type="secondary" style={{ fontSize: 11 }}>
              {filteredDrawerItems.length}{filteredDrawerItems.length !== drawerTotal ? ` of ${drawerTotal}` : ''} thread{drawerTotal !== 1 ? 's' : ''}
            </Text>
            <Divider style={{ margin: '6px 0' }} />

            {filteredDrawerItems.map((item, i) => {
              const urlId = (item.source_url || '').replace(/\/$/, '').split('/').pop()
              const entScore = drawerEntity ? item.entity_scores?.[drawerEntity] : null
              const threadItemTags = drawerCellTags?.thread_tags?.[urlId] || []
              return (
                <Card
                  key={i}
                  size="small"
                  style={{ marginBottom: 8, cursor: 'pointer' }}
                  onClick={() => setSelectedThread({ source_url: item.source_url, entity: drawerEntity, entity_scores: item.entity_scores || {}, evidence: item.evidence || '' })}
                  hoverable
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text type="secondary" style={{ fontSize: 11 }}>
                      {item.subreddit ? `r/${item.subreddit}` : ''} {urlId}
                    </Text>
                    {entScore != null && (
                      <Tag color={entScore > 0 ? 'green' : entScore < 0 ? 'red' : 'default'} style={{ fontSize: 11 }}>
                        {drawerEntity}: {typeof entScore === 'number' ? entScore.toFixed(1) : entScore}
                      </Tag>
                    )}
                  </div>
                  <div style={{ margin: '4px 0' }}>
                    <Text style={{ fontSize: 13 }}>{item.evidence}</Text>
                  </div>
                  {threadItemTags.length > 0 && (
                    <Space wrap size={2} style={{ marginTop: 4 }}>
                      {threadItemTags.map(t => (
                        <Tag key={t} style={{ fontSize: 10, lineHeight: '16px', padding: '0 4px' }}>{t}</Tag>
                      ))}
                    </Space>
                  )}
                </Card>
              )
            })}
            {filteredDrawerItems.length === 0 && <Empty description="No threads found" />}
          </>
        )}
      </Drawer>

      {/* Thread content drawer (RIGHT) */}
      <Drawer
        open={!!selectedThread}
        onClose={() => { setSelectedThread(null); setThreadContent(null) }}
        title="Thread Detail"
        placement="right"
        width={600}
        mask={false}
        styles={{ wrapper: { boxShadow: '-6px 0 16px 0 rgba(0,0,0,0.08)' } }}
      >
        <Spin spinning={threadContentLoading}>
          {threadContent ? (
            <div>
              <div style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                {threadContent.subreddit && <Tag color="blue">r/{threadContent.subreddit}</Tag>}
                <a href={selectedThread?.source_url} target="_blank" rel="noopener noreferrer"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <LinkOutlined /> Open on Reddit
                </a>
              </div>
              {/* Entity sentiment scores from dimension analysis */}
              {selectedThread?.entity_scores && Object.keys(selectedThread.entity_scores).length > 0 && (
                <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
                  <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 6 }}>Entity sentiment scores:</Text>
                  <Space size={[8, 4]} wrap>
                    {Object.entries(selectedThread.entity_scores)
                      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
                      .map(([ent, score]) => (
                        <Tag key={ent}
                          color={score > 0 ? 'green' : score < 0 ? 'red' : 'default'}
                          style={{ fontSize: 11, fontWeight: ent === selectedThread.entity ? 700 : 400,
                            border: ent === selectedThread.entity ? '2px solid' : undefined }}>
                          {ent}: {typeof score === 'number' ? score.toFixed(2) : score}
                        </Tag>
                      ))}
                  </Space>
                </div>
              )}
              <Card size="small" style={{ marginBottom: 16 }}
                title={<Text strong style={{ fontSize: 13, whiteSpace: 'normal', wordBreak: 'break-word' }}>{threadContent.title || 'Post'}</Text>}
                extra={threadContent.author && <Text type="secondary" style={{ fontSize: 11 }}>u/{threadContent.author}</Text>}>
                <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' }}>
                  {threadContent.body || '(No body)'}
                </div>
              </Card>
              {(() => {
                const entity = selectedThread?.entity
                const allComments = threadContent.comments || []
                // If entity filter set, only show comments mentioning the entity
                const comments = entity
                  ? allComments.filter(c => (c.body || '').toLowerCase().includes(entity.toLowerCase()))
                  : allComments
                if (comments.length === 0) return null
                return (
                  <>
                    <Divider orientation="left" style={{ margin: '8px 0', fontSize: 12 }}>
                      {entity
                        ? `Comments mentioning ${entity} (${comments.length} of ${allComments.length})`
                        : `Comments (${comments.length})`}
                    </Divider>
                    <Collapse size="small"
                      defaultActiveKey={comments.slice(0, 5).map(c => c.comment_id)}
                      items={comments.map(c => ({
                        key: c.comment_id,
                        label: (
                          <Text style={{ fontSize: 11 }} ellipsis>
                            {c.author ? `u/${c.author}: ` : ''}{(c.body || '').slice(0, 80)}{c.body?.length > 80 ? '\u2026' : ''}
                          </Text>
                        ),
                        children: (
                          <div style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>
                            {c.body}
                          </div>
                        ),
                      }))}
                    />
                  </>
                )
              })()}
            </div>
          ) : (
            <Empty description="Select a thread" />
          )}
        </Spin>
      </Drawer>

      {/* Chat History Drawer */}
      <Drawer
        title="Dimension Q&A History"
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        placement="right"
        width={500}
      >
        {history.map(h => (
          <Card key={h.id} size="small" style={{ marginBottom: 8 }}
            title={<Tooltip title={h.question} placement="topLeft"><Text style={{ fontSize: 12, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 340 }}>{h.question}</Text></Tooltip>}
            extra={<Space size={4}>
              <Tooltip title="Expand"><Button type="text" size="small" icon={<ExpandOutlined />} onClick={() => setExpandedQA(h)} /></Tooltip>
              <Text type="secondary" style={{ fontSize: 10 }}>{h.created_at?.slice(0, 16)}</Text>
            </Space>}>
            <div style={{ maxHeight: 200, overflow: 'auto' }}>
              <VerifiedQuoteRenderer text={h.answer} />
            </div>
          </Card>
        ))}
        {history.length === 0 && <Empty description="No history yet" />}
      </Drawer>

      {/* Cell Chat History Drawer */}
      <Drawer
        title={`Q&A History — ${drawerEntity} × ${drawerDim}`}
        open={cellHistoryOpen}
        onClose={() => setCellHistoryOpen(false)}
        placement="right"
        width={500}
      >
        {cellChatHistory.map(h => (
          <Card key={h.id} size="small" style={{ marginBottom: 8 }}
            title={<Tooltip title={h.question} placement="topLeft"><Text style={{ fontSize: 12, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 340 }}>{h.question}</Text></Tooltip>}
            extra={<Space size={4}>
              <Tooltip title="Expand"><Button type="text" size="small" icon={<ExpandOutlined />} onClick={() => setExpandedQA(h)} /></Tooltip>
              <Text type="secondary" style={{ fontSize: 10 }}>{h.created_at?.slice(0, 16)}</Text>
            </Space>}>
            <div style={{ maxHeight: 200, overflow: 'auto' }}>
              <VerifiedQuoteRenderer text={h.answer} />
            </div>
          </Card>
        ))}
        {cellChatHistory.length === 0 && <Empty description="No questions asked yet for this cell" />}
      </Drawer>

      {/* Pair Comparison History Drawer */}
      <Drawer
        title="All Entity Pair Comparisons"
        open={pairHistoryOpen}
        onClose={() => setPairHistoryOpen(false)}
        placement="right"
        width={600}
      >
        {pairComparisons.map(comp => (
          <Card key={comp.key} size="small" style={{ marginBottom: 8 }}
            title={
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <Tag color="blue" style={{ fontSize: 11 }}>{comp.dimension}</Tag>
                <Text strong style={{ fontSize: 12 }}>{comp.entity_a}</Text>
                <Text type="secondary" style={{ fontSize: 11 }}>vs</Text>
                <Text strong style={{ fontSize: 12 }}>{comp.entity_b}</Text>
              </div>
            }
            extra={<Space size={4}>
              <Tag color="blue" style={{ fontSize: 9 }}>{comp.model}</Tag>
              <Text type="secondary" style={{ fontSize: 10 }}>{comp.created_at?.slice(0, 10)}</Text>
              <Tooltip title="Load into comparison panel">
                <Button type="text" size="small" icon={<SendOutlined />} onClick={() => {
                  setPairDim(comp.dimension)
                  setPairA(comp.entity_a)
                  setPairB(comp.entity_b)
                  setPairPrompt(comp.custom_prompt || '')
                  setPairHistoryOpen(false)
                }} />
              </Tooltip>
            </Space>}
          >
            {comp.custom_prompt && (
              <div style={{ marginBottom: 8, fontSize: 12, color: '#666', fontStyle: 'italic' }}>
                {comp.custom_prompt}
              </div>
            )}
            <Space style={{ marginBottom: 8 }} wrap>
              <Tag>{comp.entity_a}: {comp.evidence_count_a} excerpts</Tag>
              <Tag>{comp.entity_b}: {comp.evidence_count_b} excerpts</Tag>
            </Space>
            <div className="md-content" style={{ fontSize: 13, lineHeight: '1.6', maxHeight: 300, overflow: 'auto' }}>
              <ReactMarkdown>{comp.answer || ''}</ReactMarkdown>
            </div>
          </Card>
        ))}
        {pairComparisons.length === 0 && <Empty description="No comparisons yet" />}
      </Drawer>

      {/* Expanded Q&A Modal */}
      <Modal
        title={<span style={{ fontSize: 14 }}>Q&A Detail</span>}
        open={!!expandedQA}
        onCancel={() => setExpandedQA(null)}
        footer={<Button onClick={() => setExpandedQA(null)}>Close</Button>}
        width={700}
      >
        {expandedQA && (
          <div>
            <div style={{ marginBottom: 12 }}>
              <Text type="secondary" style={{ fontSize: 11 }}>Question — {expandedQA.created_at?.slice(0, 16)}</Text>
              <div style={{ marginTop: 4, padding: '8px 12px', background: '#f5f5f5', borderRadius: 6, fontSize: 13, whiteSpace: 'pre-wrap', userSelect: 'text' }}>
                {expandedQA.question}
              </div>
            </div>
            <Divider style={{ margin: '8px 0' }} />
            <div>
              <Text type="secondary" style={{ fontSize: 11 }}>Answer</Text>
              <div style={{ marginTop: 4, padding: '8px 12px', background: '#fafafa', borderRadius: 6, userSelect: 'text' }}>
                <VerifiedQuoteRenderer text={expandedQA.answer} />
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}

function round3(v) { return Math.round(v * 1000) / 1000 }
