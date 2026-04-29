import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Spin, Table, Tag, Button, Select, Radio, Empty, Space, Statistic,
  Drawer, Typography, Divider, Checkbox, Input, InputNumber, Modal, List, Collapse, Tooltip } from 'antd'
import { DownloadOutlined, HeatMapOutlined, SendOutlined, HistoryOutlined,
  InfoCircleOutlined, ArrowRightOutlined, LinkOutlined, RobotOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import { downloadCSV } from '../utils/csvExport'
import ExportHtmlButton from '../components/ExportHtmlButton'
import VerifiedQuoteRenderer from '../utils/VerifiedQuoteRenderer'
import useAvailableModels from '../utils/useAvailableModels'

const { Text, Paragraph } = Typography

// Color scale for heatmap — distinct stepped colors for L/M/H
function heatColor(val, max) {
  if (!val || !max) return '#fff'
  const t = Math.min(val / max, 1)
  if (t < 0.25) return '#fee2e2'    // L — light pink
  if (t < 0.6)  return '#f97316'    // M — solid orange
  return '#dc2626'                   // H — solid red
}
function heatTextColor(val, max) {
  if (!val || !max) return '#999'
  const t = Math.min(val / max, 1)
  if (t < 0.25) return '#333'       // L — dark text on light bg
  return '#fff'                      // M, H — white text on colored bg
}
function heatLabel(val, max) {
  if (!val) return 'L'
  const t = val / max
  if (t < 0.25) return 'L'
  if (t < 0.6) return 'M'
  return 'H'
}

export default function CoMention() {
  const { filters, projectId, runId, runs, project } = useOutletContext()
  const { raw: availableModels } = useAvailableModels('gpt-5.4-mini')
  const [loading, setLoading] = useState(false)
  const [level, setLevel] = useState('post')
  const [matrixData, setMatrixData] = useState(null)
  const [normalized, setNormalized] = useState(false)
  const [minMentions, setMinMentions] = useState(0)

  // Filters
  const [subreddits, setSubreddits] = useState([])     // full list
  const [selSubs, setSelSubs] = useState([])            // selected
  const [topicsList, setTopicsList] = useState([])       // full list
  const [selTopics, setSelTopics] = useState([])         // selected

  // Detail drawer (LEFT)
  const [detailOpen, setDetailOpen] = useState(false)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailData, setDetailData] = useState(null)
  const [detailPair, setDetailPair] = useState(null)

  // Thread detail drawer (RIGHT)
  const [selectedThread, setSelectedThread] = useState(null)
  const [threadContent, setThreadContent] = useState(null)
  const [threadContentLoading, setThreadContentLoading] = useState(false)

  // Fetch original post+comments when a thread is selected
  useEffect(() => {
    if (!selectedThread?.source_url || !projectId) { setThreadContent(null); return }
    setThreadContentLoading(true)
    api.get('/analysis/thread-content', { params: { source_url: selectedThread.source_url, project_id: projectId } })
      .then(r => setThreadContent(r.data))
      .catch(() => setThreadContent(null))
      .finally(() => setThreadContentLoading(false))
  }, [selectedThread?.source_url, projectId])

  // Co-mention pair comparison results (from meta-analysis)
  const [pairComparisons, setPairComparisons] = useState(null)

  // AI Chat
  const [chatQuestion, setChatQuestion] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [chatResult, setChatResult] = useState(null)
  const [usePageFilters, setUsePageFilters] = useState(true)
  const [chatModel, setChatModel] = useState('gpt-5.4-mini')
  const [history, setHistory] = useState([])
  const [historyOpen, setHistoryOpen] = useState(false)

  // Pair-scoped AI Chat (left drawer)
  const [pairChatOpen, setPairChatOpen] = useState(false)
  const [pairChatQuestion, setPairChatQuestion] = useState('')
  const [pairChatLoading, setPairChatLoading] = useState(false)
  const [pairChatResult, setPairChatResult] = useState(null)
  const [pairChatModel, setPairChatModel] = useState('gpt-5.4-mini')
  const [pairChatHistory, setPairChatHistory] = useState([])
  const [pairHistoryOpen, setPairHistoryOpen] = useState(false)

  // Tag pre-filter for AI chat
  const [availableTags, setAvailableTags] = useState([])
  const [chatTagIds, setChatTagIds] = useState([])
  const [pairChatTagIds, setPairChatTagIds] = useState([])
  const [chatRequestQuotes, setChatRequestQuotes] = useState(false)
  const [pairChatRequestQuotes, setPairChatRequestQuotes] = useState(false)

  useEffect(() => {
    if (!availableModels.length) return
    if (!availableModels.includes(chatModel)) setChatModel(availableModels[0])
    if (!availableModels.includes(pairChatModel)) setPairChatModel(availableModels[0])
  }, [availableModels, chatModel, pairChatModel])

  // Detail thread topic filter + sort
  const [detailTopicFilter, setDetailTopicFilter] = useState(null)
  const [detailSort, setDetailSort] = useState('gap_desc')

  const selectedRun = runs?.find(r => r.id === runId)
  const hasPipeline = (
    selectedRun?.steps?.includes('pipeline') ||
    (selectedRun?.capabilities?.entity_sentiment || 0) > 0 ||
    (selectedRun?.capabilities?.has_post_entities || false)
  )
  const useConsolidated = selectedRun?.has_consolidated_tags === 1
  const targetCompany = project?.target_company || ''

  // Fetch available tags for project
  useEffect(() => {
    if (!projectId) { setAvailableTags([]); return }
    api.get(`/tags/${projectId}`)
      .then(r => setAvailableTags((Array.isArray(r.data) ? r.data : []).filter(t => t.total_matched > 0)))
      .catch(() => setAvailableTags([]))
  }, [projectId])

  // Fetch subreddits + topics for filter sidebar + pair comparisons
  useEffect(() => {
    if (!runId || !hasPipeline) return
    api.get('/analysis/pipeline-comention-subreddits', { params: { run_id: runId } })
      .then(r => {
        const list = Array.isArray(r.data) ? r.data : []
        setSubreddits(list)
        setSelSubs(list.map(s => s.name))
      }).catch(() => setSubreddits([]))
    api.get('/analysis/pipeline-comention-topics', { params: { run_id: runId, use_consolidated: useConsolidated } })
      .then(r => {
        const list = Array.isArray(r.data) ? r.data : []
        setTopicsList(list)
        setSelTopics(list.map(t => t.name))
      }).catch(() => setTopicsList([]))
    api.get('/jobs/meta-analysis/comention-pairs', { params: { run_id: runId, source_level: level === 'post+comment' || level === 'thread' ? 'all' : level } })
      .then(r => setPairComparisons(r.data?.pairs || []))
      .catch(() => setPairComparisons(null))
  }, [runId, hasPipeline, useConsolidated, level])

  // Build filter params
  const filterParams = useMemo(() => {
    const p = {}
    if (selSubs.length > 0 && selSubs.length < subreddits.length) p.subreddits = selSubs.join(',')
    if (selTopics.length > 0 && selTopics.length < topicsList.length) p.topics = selTopics.join(',')
    return p
  }, [selSubs, selTopics, subreddits, topicsList])

  // Fetch matrix
  useEffect(() => {
    if (!runId || !hasPipeline) { setMatrixData(null); return }
    setLoading(true)
    api.get('/analysis/pipeline-comention-matrix', { params: { run_id: runId, level, ...filterParams } })
      .then(r => setMatrixData(r.data))
      .catch(() => setMatrixData(null))
      .finally(() => setLoading(false))
  }, [runId, level, hasPipeline, filterParams])

  // Fetch chat history
  useEffect(() => {
    if (!runId || !projectId) return
    api.get('/analysis/comention-chat-history', { params: { project_id: projectId, run_id: runId } })
      .then(r => setHistory(Array.isArray(r.data) ? r.data : []))
      .catch(() => setHistory([]))
  }, [runId, projectId])

  // Fetch pair-scoped chat history when detail pair changes
  useEffect(() => {
    if (!runId || !projectId || !detailPair) { setPairChatHistory([]); return }
    api.get('/analysis/comention-pair-chat-history', {
      params: { project_id: projectId, run_id: runId, entity_a: detailPair.a, entity_b: detailPair.b }
    }).then(r => setPairChatHistory(Array.isArray(r.data) ? r.data : []))
      .catch(() => setPairChatHistory([]))
  }, [runId, projectId, detailPair?.a, detailPair?.b])

  const entities = matrixData?.entities || []
  const matrix = matrixData?.matrix || []
  const maxOffDiag = useMemo(() => {
    let mx = 1
    for (let i = 0; i < matrix.length; i++)
      for (let j = 0; j < matrix.length; j++)
        if (i !== j && matrix[i][j] > mx) mx = matrix[i][j]
    return mx
  }, [matrix])

  // Normalized matrix: divide each cell by diagonal of the ROW entity
  const normMatrix = useMemo(() => {
    if (!matrix.length) return []
    return matrix.map((row, i) => {
      const diag = matrix[i]?.[i] || 1
      return row.map((val, j) => i === j ? 1 : (diag > 0 ? val / diag : 0))
    })
  }, [matrix])
  const maxNormOffDiag = useMemo(() => {
    let mx = 0.01
    for (let i = 0; i < normMatrix.length; i++)
      for (let j = 0; j < normMatrix.length; j++)
        if (i !== j && normMatrix[i][j] > mx) mx = normMatrix[i][j]
    return mx
  }, [normMatrix])

  // Filter out entities with fewer than minMentions (diagonal value)
  const filteredIndices = useMemo(() => {
    if (!minMentions) return entities.map((_, i) => i)
    return entities.map((_, i) => i).filter(i => (matrix[i]?.[i] || 0) >= minMentions)
  }, [entities, matrix, minMentions])
  const filteredEntities = useMemo(() => filteredIndices.map(i => entities[i]), [filteredIndices, entities])

  // Recompute maxOffDiag for filtered set
  const filteredMaxOffDiag = useMemo(() => {
    let mx = 1
    for (const i of filteredIndices)
      for (const j of filteredIndices)
        if (i !== j && matrix[i]?.[j] > mx) mx = matrix[i][j]
    return mx
  }, [matrix, filteredIndices])
  const filteredMaxNormOffDiag = useMemo(() => {
    let mx = 0.01
    for (const i of filteredIndices)
      for (const j of filteredIndices)
        if (i !== j && (normMatrix[i]?.[j] || 0) > mx) mx = normMatrix[i][j]
    return mx
  }, [normMatrix, filteredIndices])

  // Cell click → detail drawer (LEFT side)
  const handleCellClick = useCallback((entityA, entityB) => {
    if (entityA === entityB) return
    setDetailPair({ a: entityA, b: entityB })
    setDetailOpen(true)
    setDetailLoading(true)
    setDetailData(null)
    setDetailTopicFilter(null)
    api.get('/analysis/pipeline-comention-detail', {
      params: { run_id: runId, entity_a: entityA, entity_b: entityB, level, ...filterParams }
    }).then(r => setDetailData(r.data))
      .catch(() => setDetailData(null))
      .finally(() => setDetailLoading(false))
  }, [runId, level, filterParams])

  // Filtered & sorted threads in detail drawer
  const filteredDetailThreads = useMemo(() => {
    if (!detailData?.threads) return []
    let threads = [...detailData.threads]
    // Sort
    switch (detailSort) {
      case 'gap_desc':  // largest sentiment gap between the pair
        threads.sort((x, y) => Math.abs((y.a_score || 0) - (y.b_score || 0)) - Math.abs((x.a_score || 0) - (x.b_score || 0)))
        break
      case 'a_asc':  // left entity sentiment low→high
        threads.sort((x, y) => (x.a_score || 0) - (y.a_score || 0))
        break
      case 'a_desc': // left entity sentiment high→low
        threads.sort((x, y) => (y.a_score || 0) - (x.a_score || 0))
        break
      case 'b_asc':  // right entity sentiment low→high
        threads.sort((x, y) => (x.b_score || 0) - (y.b_score || 0))
        break
      case 'b_desc': // right entity sentiment high→low
        threads.sort((x, y) => (y.b_score || 0) - (x.b_score || 0))
        break
      default: break
    }
    return threads
  }, [detailData, detailTopicFilter, detailSort])

  // Pair-scoped AI Chat submit (left drawer)
  const handlePairChatSubmit = async () => {
    if (!pairChatQuestion.trim() || !runId || !detailPair) return
    setPairChatLoading(true)
    setPairChatResult(null)
    try {
      const r = await api.post('/analysis/comention-pair-chat', {
        project_id: projectId,
        run_id: runId,
        entity_a: detailPair.a,
        entity_b: detailPair.b,
        question: pairChatQuestion,
        level,
        subreddits: selSubs.length < subreddits.length ? selSubs : null,
        topics: selTopics.length < topicsList.length ? selTopics : null,
        tag_ids: pairChatTagIds.length ? pairChatTagIds : null,
        request_quotes: pairChatRequestQuotes,
        model: pairChatModel,
      }, { timeout: 120000 })
      setPairChatResult(r.data)
      // Refresh pair history
      api.get('/analysis/comention-pair-chat-history', {
        params: { project_id: projectId, run_id: runId, entity_a: detailPair.a, entity_b: detailPair.b }
      }).then(r => setPairChatHistory(Array.isArray(r.data) ? r.data : []))
        .catch(() => {})
    } catch { setPairChatResult({ error: 'Failed to get answer' }) }
    finally { setPairChatLoading(false) }
  }

  // AI Chat submit
  const handleChatSubmit = async () => {
    if (!chatQuestion.trim() || !runId) return
    setChatLoading(true)
    setChatResult(null)
    try {
      const r = await api.post('/analysis/comention-chat', {
        project_id: projectId,
        run_id: runId,
        question: chatQuestion,
        level,
        subreddits: usePageFilters ? (selSubs.length < subreddits.length ? selSubs : null) : null,
        topics: usePageFilters ? (selTopics.length < topicsList.length ? selTopics : null) : null,
        use_page_filters: usePageFilters,
        tag_ids: chatTagIds.length ? chatTagIds : null,
        request_quotes: chatRequestQuotes,
        model: chatModel,
      }, { timeout: 120000 })
      setChatResult(r.data)
      // Refresh history
      api.get('/analysis/comention-chat-history', { params: { project_id: projectId, run_id: runId } })
        .then(r => setHistory(Array.isArray(r.data) ? r.data : []))
        .catch(() => {})
    } catch { setChatResult({ error: 'Failed to get answer' }) }
    finally { setChatLoading(false) }
  }

  if (!hasPipeline) {
    return (
      <Card>
        <Empty description="Co-mention heatmap requires a pipeline analysis run with Entity Sentiment enabled." />
      </Card>
    )
  }

  return (
    <Spin spinning={loading}>
      {/* Header */}
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>
          <HeatMapOutlined style={{ marginRight: 8 }} />Entity Co-Mention Analysis
        </span>
        <Space>
          <ExportHtmlButton page="comention" params={{ run_id: runId, project_id: projectId, level }} />
          <Text type="secondary" style={{ fontSize: 11 }}>Co-mention level:</Text>
          <Radio.Group size="small" value={level} onChange={e => setLevel(e.target.value)} buttonStyle="solid">
            <Radio.Button value="thread">Thread</Radio.Button>
            <Radio.Button value="post">Post</Radio.Button>
            <Radio.Button value="post+comment">Post+Comment</Radio.Button>
            <Radio.Button value="comment">Comment</Radio.Button>
          </Radio.Group>
        </Space>
      </div>

      <Row gutter={12}>
        {/* LEFT SIDEBAR — Filters */}
        <Col style={{ width: 200, flexShrink: 0 }}>
          <Card size="small" title="Subreddits" bodyStyle={{ maxHeight: 220, overflow: 'auto', padding: '4px 8px' }}
            extra={<a style={{ fontSize: 10 }} onClick={() =>
              setSelSubs(selSubs.length === subreddits.length ? [] : subreddits.map(s => s.name))
            }>{selSubs.length === subreddits.length ? 'None' : 'All'}</a>}>
            {subreddits.map(s => (
              <div key={s.name} style={{ fontSize: 11, lineHeight: '22px' }}>
                <Checkbox checked={selSubs.includes(s.name)}
                  onChange={e => setSelSubs(prev => e.target.checked ? [...prev, s.name] : prev.filter(x => x !== s.name))}>
                  {s.name} <span style={{ color: '#999' }}>({s.count})</span>
                </Checkbox>
              </div>
            ))}
          </Card>
          <Card size="small" title="Topics" style={{ marginTop: 8 }} bodyStyle={{ maxHeight: 300, overflow: 'auto', padding: '4px 8px' }}
            extra={<a style={{ fontSize: 10 }} onClick={() =>
              setSelTopics(selTopics.length === topicsList.length ? [] : topicsList.map(t => t.name))
            }>{selTopics.length === topicsList.length ? 'None' : 'All'}</a>}>
            {topicsList.slice(0, 40).map(t => (
              <div key={t.name} style={{ fontSize: 11, lineHeight: '22px' }}>
                <Checkbox checked={selTopics.includes(t.name)}
                  onChange={e => setSelTopics(prev => e.target.checked ? [...prev, t.name] : prev.filter(x => x !== t.name))}>
                  {t.name} <span style={{ color: '#999' }}>({t.count})</span>
                </Checkbox>
              </div>
            ))}
          </Card>
        </Col>

        {/* MAIN — Heatmap + Chat */}
        <Col flex="1" style={{ minWidth: 0 }}>
          {entities.length > 0 ? (
            <Card size="small" title="Co-Mentioned Entities"
              extra={<Space>
                <Tag>{filteredEntities.length}{filteredEntities.length < entities.length ? `/${entities.length}` : ''} entities</Tag>
                <Text type="secondary" style={{ fontSize: 11 }}>Min mentions:</Text>
                <InputNumber size="small" min={0} max={9999} value={minMentions}
                  onChange={v => setMinMentions(v ?? 0)} style={{ width: 70 }} />
                <Radio.Group size="small" value={normalized ? 'norm' : 'raw'} onChange={e => setNormalized(e.target.value === 'norm')} buttonStyle="solid">
                  <Radio.Button value="raw">Raw Counts</Radio.Button>
                  <Radio.Button value="norm">Normalized</Radio.Button>
                </Radio.Group>
                <Tag>H = High  M = Medium  L = Low</Tag>
                <Button icon={<DownloadOutlined />} size="small" onClick={() => {
                  const headers = ['Entity', ...filteredEntities]
                  const src = normalized ? normMatrix : matrix
                  const rows = filteredIndices.map(i => [entities[i], ...filteredIndices.map(j => normalized ? (src[i]?.[j] || 0).toFixed(3) : (src[i]?.[j] || 0))])
                  downloadCSV('comention_matrix.csv', headers, rows)
                }} />
              </Space>}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}>
                  <thead>
                    <tr>
                      <th style={{ padding: '6px 10px', textAlign: 'left', borderBottom: '2px solid #d4a843', minWidth: 120 }}>
                        Main Discussion Banks ↓
                      </th>
                      {filteredEntities.map(e => (
                        <th key={e} style={{
                          padding: '6px 8px', textAlign: 'center', borderBottom: '2px solid #d4a843',
                          minWidth: 60, maxWidth: 90, fontSize: 11, fontWeight: 600,
                          writingMode: filteredEntities.length > 8 ? 'vertical-lr' : 'horizontal-tb',
                          color: e === targetCompany ? '#d43d3d' : '#333',
                        }}>{e}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredIndices.map(i => {
                      const rowEntity = entities[i]
                      return (
                      <tr key={rowEntity}>
                        <td style={{
                          padding: '6px 10px', fontWeight: 600, borderBottom: '1px solid #f0f0f0',
                          color: rowEntity === targetCompany ? '#d43d3d' : '#333', whiteSpace: 'nowrap',
                        }}>{rowEntity}</td>
                        {filteredIndices.map(j => {
                          const colEntity = entities[j]
                          const rawVal = matrix[i]?.[j] || 0
                          const normVal = normMatrix[i]?.[j] || 0
                          const displayVal = normalized ? normVal : rawVal
                          const displayMax = normalized ? filteredMaxNormOffDiag : filteredMaxOffDiag
                          const isDiag = i === j
                          return (
                            <td key={colEntity} style={{
                              padding: '4px 6px', textAlign: 'center', borderBottom: '1px solid #f0f0f0',
                              background: isDiag ? '#f5f5f5' : heatColor(displayVal, displayMax),
                              cursor: isDiag ? 'default' : 'pointer',
                              fontWeight: 600, fontSize: 12,
                              color: isDiag ? '#999' : heatTextColor(displayVal, displayMax),
                              transition: 'box-shadow 0.15s',
                            }}
                            onClick={() => !isDiag && rawVal > 0 && handleCellClick(rowEntity, colEntity)}
                            onMouseEnter={e => { if (!isDiag && rawVal > 0) e.currentTarget.style.boxShadow = 'inset 0 0 0 2px #d4a843' }}
                            onMouseLeave={e => { e.currentTarget.style.boxShadow = 'none' }}
                            title={isDiag
                              ? `${rowEntity}: mentioned in ${rawVal} ${level}s`
                              : `${rowEntity} + ${colEntity}: co-mentioned in ${rawVal} ${level}s${normalized ? ` (${(normVal * 100).toFixed(1)}% of ${rowEntity})` : ''}`}>
                              {isDiag
                                ? rawVal
                                : (rawVal > 0
                                  ? normalized
                                    ? <>{heatLabel(displayVal, displayMax)} <span style={{fontSize:9,opacity:0.7}}>({(normVal * 100).toFixed(0)}%)</span></>
                                    : <>{heatLabel(displayVal, displayMax)} <span style={{fontSize:9,opacity:0.7}}>({rawVal})</span></>
                                  : '')}
                            </td>
                          )
                        })}
                      </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : (
            <Card><Empty description="No entity sentiment data" /></Card>
          )}

          {/* AI Q&A Section */}
          <Card size="small" title="AI Co-Mention Analysis" style={{ marginTop: 12 }}
            extra={<Space>
              {availableTags.length > 0 && (
                <Select size="small" mode="multiple" allowClear
                  placeholder="Filter by tag"
                  value={chatTagIds} onChange={setChatTagIds}
                  style={{ minWidth: 140, maxWidth: 260, fontSize: 11 }}
                  maxTagCount={1} maxTagTextLength={12}
                  options={availableTags.map(t => ({ value: t.id, label: t.name }))} />
              )}
              <Checkbox checked={usePageFilters} onChange={e => setUsePageFilters(e.target.checked)}>
                <Text style={{ fontSize: 11 }}>Apply page filters</Text>
              </Checkbox>
              <Checkbox checked={chatRequestQuotes} onChange={e => setChatRequestQuotes(e.target.checked)}>
                <Text style={{ fontSize: 11 }}>Verify quotes</Text>
              </Checkbox>
              <Select size="small" value={chatModel} onChange={setChatModel} style={{ width: 130 }}
                options={availableModels.map(m => ({ value: m, label: m }))} />
              {history.length > 0 && (
                <Button size="small" icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)}>
                  History ({history.length})
                </Button>
              )}
            </Space>}>
            <div style={{ display: 'flex', gap: 8 }}>
              <Input.TextArea value={chatQuestion} onChange={e => setChatQuestion(e.target.value)}
                placeholder="Ask about co-mentions, e.g. 'How does Wells Fargo compare to Chase in fraud-related discussions?'"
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
                        <Tag>Entities: {chatResult.filter_entities?.join(', ')}</Tag>
                        <Tag>{chatResult.excerpt_count} excerpts analyzed</Tag>
                      </div>
                    )}
                    <VerifiedQuoteRenderer text={chatResult.answer} />
                  </>
                )}
              </div>
            )}
          </Card>
        </Col>
      </Row>

      {/* Detail Drawer — LEFT side */}
      <Drawer
        title={detailPair ? `${detailPair.a} × ${detailPair.b}` : 'Co-Mention Detail'}
        open={detailOpen} onClose={() => { setDetailOpen(false); setPairChatOpen(false); setPairChatResult(null) }}
        placement="left" width={620} destroyOnClose
        extra={
          <Space>
            <Tooltip title="AI Assistant">
              <Button icon={<RobotOutlined />} size="small"
                type={pairChatOpen ? 'primary' : 'text'}
                onClick={() => setPairChatOpen(v => !v)} />
            </Tooltip>
            {pairChatHistory.length > 0 && (
              <Tooltip title="Chat History">
                <Button icon={<HistoryOutlined />} size="small" type="text"
                  onClick={() => setPairHistoryOpen(true)}>
                  {pairChatHistory.length}
                </Button>
              </Tooltip>
            )}
          </Space>
        }>
        <Spin spinning={detailLoading}>
          {/* Pair-scoped AI Chat */}
          {pairChatOpen && detailPair && (
            <Card size="small" style={{ marginBottom: 12, background: '#f6f0ff', border: '1px solid #d3adf7' }}
              title={<span style={{ fontSize: 12 }}><RobotOutlined style={{ marginRight: 6 }} />Ask about {detailPair.a} vs {detailPair.b}</span>}
              extra={
                <Space size={4}>
                  {availableTags.length > 0 && (
                    <Select size="small" mode="multiple" allowClear
                      placeholder="Filter by tag"
                      value={pairChatTagIds} onChange={setPairChatTagIds}
                      style={{ minWidth: 120, maxWidth: 200, fontSize: 10 }}
                      maxTagCount={1} maxTagTextLength={10}
                      options={availableTags.map(t => ({ value: t.id, label: t.name }))} />
                  )}
                  <Checkbox checked={pairChatRequestQuotes} onChange={e => setPairChatRequestQuotes(e.target.checked)}>
                    <Text style={{ fontSize: 10 }}>Verify quotes</Text>
                  </Checkbox>
                  <Select size="small" value={pairChatModel} onChange={setPairChatModel} style={{ width: 120, fontSize: 11 }}
                    options={availableModels.map(m => ({ value: m, label: m }))} />
                </Space>
              }>
              <div style={{ display: 'flex', gap: 8 }}>
                <Input.TextArea value={pairChatQuestion} onChange={e => setPairChatQuestion(e.target.value)}
                  placeholder={`e.g. "What do people say about ${detailPair.a} vs ${detailPair.b} on fees?"`}
                  autoSize={{ minRows: 2, maxRows: 4 }} style={{ flex: 1, fontSize: 12 }}
                  onPressEnter={e => { if (!e.shiftKey) { e.preventDefault(); handlePairChatSubmit() } }} />
                <Button type="primary" icon={<SendOutlined />} loading={pairChatLoading}
                  onClick={handlePairChatSubmit} style={{ alignSelf: 'flex-end' }}>Ask</Button>
              </div>
              {pairChatResult && (
                <div style={{ marginTop: 10, padding: 10, background: '#fff', borderRadius: 4, fontSize: 12 }}>
                  {pairChatResult.error ? (
                    <Text type="danger">{pairChatResult.error}</Text>
                  ) : (
                    <>
                      <div style={{ marginBottom: 6 }}>
                        <Tag>{pairChatResult.excerpt_count} excerpts analyzed</Tag>
                      </div>
                      <VerifiedQuoteRenderer text={pairChatResult.answer} />
                    </>
                  )}
                </div>
              )}
            </Card>
          )}
          {detailData ? (
            <div>
              {/* Stats */}
              <Row gutter={16} style={{ marginBottom: 12 }}>
                <Col span={8}>
                  <Statistic title={`Co-mentioned ${level}s`} value={detailData.co_mention_count} />
                </Col>
                {detailData.sentiment && Object.entries(detailData.sentiment).map(([entity, data]) => (
                  <Col span={8} key={entity}>
                    <Statistic title={entity} value={data.avg_score} precision={2}
                      valueStyle={{ color: data.avg_score >= 0.1 ? '#52c41a' : data.avg_score <= -0.1 ? '#ff4d4f' : '#666' }}
                      suffix={<Text type="secondary" style={{ fontSize: 11 }}>({data.count})</Text>} />
                  </Col>
                ))}
              </Row>

              {/* Meta-analysis pair comparison */}
              {(() => {
                const pc = pairComparisons?.find(p =>
                  (p.entity_a === detailPair?.a && p.entity_b === detailPair?.b) ||
                  (p.entity_a === detailPair?.b && p.entity_b === detailPair?.a)
                )
                if (pc?.comparison) {
                  return (
                    <div style={{ background: '#f6ffed', padding: '8px 10px', borderRadius: 4, marginBottom: 12, fontSize: 12, border: '1px solid #b7eb8f' }}>
                      <Text strong style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
                        <InfoCircleOutlined style={{ marginRight: 4 }} />AI Comparison
                        {pc.sentiment_winner && pc.sentiment_winner !== 'tie' && (
                          <Tag color="blue" style={{ marginLeft: 8, fontSize: 10 }}>Winner: {pc.sentiment_winner}</Tag>
                        )}
                      </Text>
                      <div style={{ color: '#333' }}>{pc.comparison}</div>
                      {pc.key_themes?.length > 0 && (
                        <div style={{ marginTop: 4 }}>
                          {pc.key_themes.map((t, j) => <Tag key={j} style={{ fontSize: 10 }}>{t}</Tag>)}
                        </div>
                      )}
                    </div>
                  )
                }
                return (
                  <div style={{ background: '#fffbe6', padding: '6px 10px', borderRadius: 4, marginBottom: 12, fontSize: 11 }}>
                    <InfoCircleOutlined style={{ marginRight: 4 }} />
                    Run <b>Co-Mention Pair Comparison</b> in Configuration → Meta-Analysis for AI-generated comparative summaries of entity pairs.
                  </div>
                )
              })()}

              {/* Top topics — clickable as filter */}
              {detailData.top_topics?.length > 0 && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <Text strong style={{ fontSize: 12 }}>Top Topics Discussed Together</Text>
                    {detailTopicFilter && (
                      <a style={{ fontSize: 11 }} onClick={() => setDetailTopicFilter(null)}>Clear filter</a>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 12 }}>
                    {detailData.top_topics.map(t => (
                      <Tag key={t.topic} color={detailTopicFilter === t.topic ? 'gold' : 'blue'}
                        style={{ cursor: 'pointer', fontSize: 11 }}
                        onClick={() => setDetailTopicFilter(prev => prev === t.topic ? null : t.topic)}>
                        {t.topic} ({t.count})
                      </Tag>
                    ))}
                  </div>
                </>
              )}

              {/* Thread list with richer info */}
              <Divider style={{ margin: '8px 0' }} />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <Text strong style={{ fontSize: 12 }}>Threads ({filteredDetailThreads.length})</Text>
                <Select size="small" value={detailSort} onChange={setDetailSort}
                  style={{ width: 200, fontSize: 11 }}
                  options={[
                    { value: 'gap_desc', label: 'Largest sentiment gap' },
                    { value: 'a_asc', label: `${detailPair?.a || 'Left'}: low → high` },
                    { value: 'a_desc', label: `${detailPair?.a || 'Left'}: high → low` },
                    { value: 'b_asc', label: `${detailPair?.b || 'Right'}: low → high` },
                    { value: 'b_desc', label: `${detailPair?.b || 'Right'}: high → low` },
                  ]} />
              </div>
              <div style={{ maxHeight: 500, overflow: 'auto' }}>
                {filteredDetailThreads.map((t, i) => {
                  const isSelected = selectedThread?.source_url === t.source_url
                  return (
                  <div key={i} style={{
                    padding: 8, marginBottom: 6, borderRadius: 4,
                    cursor: 'pointer',
                    background: isSelected ? '#e6f4ff' : '#fafafa',
                    border: isSelected ? '1px solid #91caff' : '1px solid #f0f0f0',
                  }} onClick={() => setSelectedThread(t)}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <Text style={{ fontSize: 11, color: '#666' }}>
                        {t.subreddit && <Tag style={{ fontSize: 10 }}>{t.subreddit}</Tag>}
                        {t.source_url?.replace(/https?:\/\/(old\.)?reddit\.com\/r\//, 'r/')?.slice(0, 60)}
                      </Text>
                      <ArrowRightOutlined style={{ color: '#999', fontSize: 10 }} />
                    </div>
                    <div style={{ display: 'flex', gap: 12, fontSize: 11 }}>
                      {t.a_context && (
                        <div style={{ flex: 1, borderLeft: `2px solid ${(t.a_score || 0) < 0 ? '#ff4d4f' : '#52c41a'}`, paddingLeft: 6 }}>
                          <Text strong style={{ fontSize: 10 }}>{detailPair.a}: {t.a_score?.toFixed(2)}</Text>
                          <div style={{ color: '#666', fontSize: 11 }}>{t.a_context}</div>
                        </div>
                      )}
                      {t.b_context && (
                        <div style={{ flex: 1, borderLeft: `2px solid ${(t.b_score || 0) < 0 ? '#ff4d4f' : '#52c41a'}`, paddingLeft: 6 }}>
                          <Text strong style={{ fontSize: 10 }}>{detailPair.b}: {t.b_score?.toFixed(2)}</Text>
                          <div style={{ color: '#666', fontSize: 11 }}>{t.b_context}</div>
                        </div>
                      )}
                    </div>
                  </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <Empty description="Click a cell in the heatmap" />
          )}
        </Spin>
      </Drawer>

      {/* Thread detail drawer — RIGHT side */}
      <Drawer open={!!selectedThread} onClose={() => { setSelectedThread(null); setThreadContent(null) }}
        title={selectedThread ? `${detailPair?.a} + ${detailPair?.b}` : 'Thread Detail'}
        placement="right" width={720} mask={false}
        styles={{ wrapper: { boxShadow: '-6px 0 16px 0 rgba(0,0,0,0.08)' } }}>
        <Spin spinning={threadContentLoading}>
        {selectedThread && (() => {
          const t = selectedThread
          const aItems = t.a_items || []
          const bItems = t.b_items || []
          const commentA = aItems.filter(i => i.source_type === 'comment')
          const commentB = bItems.filter(i => i.source_type === 'comment')
          const mentionedCommentIds = new Set([
            ...commentA.map(i => i.comment_id),
            ...commentB.map(i => i.comment_id),
          ].filter(Boolean))

          // Build a helper that finds a threadContent comment by id OR author fallback
          const findComment = (cid) => {
            const comments = threadContent?.comments || []
            // Try exact comment_id match first
            let match = comments.find(c => c.comment_id === cid || String(c.comment_id) === String(cid))
            if (match) return match
            // Fallback: LLM may have used author name as comment_id
            match = comments.find(c => c.author === cid || c.author === `u/${cid}`)
            if (match) return match
            // Fallback: partial match (comment_id contains cid or vice versa)
            match = comments.find(c => (c.comment_id && cid && (String(c.comment_id).includes(cid) || cid.includes(String(c.comment_id)))))
            return match || null
          }

          const renderSentiment = (item, entity) => (
            <div style={{ borderLeft: `3px solid ${(item.score || 0) < 0 ? '#ff4d4f' : (item.score || 0) > 0 ? '#52c41a' : '#d9d9d9'}`,
              paddingLeft: 8, marginBottom: 4, marginTop: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 2 }}>
                <Text strong style={{ fontSize: 11 }}>{entity}</Text>
                <Tag color={(item.score || 0) < 0 ? 'red' : (item.score || 0) > 0 ? 'green' : 'default'}
                  style={{ fontSize: 10 }}>{(item.score || 0).toFixed(2)}</Tag>
              </div>
              <Text style={{ fontSize: 11, color: '#666' }}>{item.context}</Text>
            </div>
          )

          return (
            <div>
              <div style={{ marginBottom: 12 }}>
                {t.subreddit && <Tag color="blue">{t.subreddit}</Tag>}
                <a href={t.source_url} target="_blank" rel="noopener noreferrer"
                   style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 8 }}>
                  <LinkOutlined /> Open on Reddit
                </a>
              </div>

              {/* Original Post */}
              <Card size="small" style={{ marginBottom: 16 }}
                title={<Text strong style={{ fontSize: 13, whiteSpace: 'normal', wordBreak: 'break-word' }}>{threadContent?.title || 'Post'}</Text>}
                extra={threadContent?.author && <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>u/{threadContent.author}</Text>}>
                <div style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', maxHeight: 300, overflow: 'auto' }}>
                  {threadContentLoading ? '(Loading…)' : (threadContent?.body || '(No post body — this may be a link post)')}
                </div>
                {(aItems.filter(i => i.source_type === 'thread').length > 0 || bItems.filter(i => i.source_type === 'thread').length > 0) && (
                  <div style={{ marginTop: 8, padding: '6px 0', borderTop: '1px solid #f0f0f0' }}>
                    <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 4 }}>Thread-level entity sentiment (AI summary):</Text>
                    {aItems.filter(i => i.source_type === 'thread').map((item, i) =>
                      <div key={`pa${i}`}>{renderSentiment(item, detailPair?.a)}</div>)}
                    {bItems.filter(i => i.source_type === 'thread').map((item, i) =>
                      <div key={`pb${i}`}>{renderSentiment(item, detailPair?.b)}</div>)}
                  </div>
                )}
              </Card>

              {/* Comments with entity mentions */}
              {mentionedCommentIds.size > 0 && (
                <>
                  <Divider orientation="left" style={{ margin: '8px 0', fontSize: 12 }}>
                    Comments with entity mentions ({mentionedCommentIds.size})
                  </Divider>
                  <Collapse size="small" defaultActiveKey={[...mentionedCommentIds].slice(0, 3)}
                    items={[...mentionedCommentIds].map(cid => {
                      const comment = findComment(cid)
                      // Also check analysis items for author info (LLM may have author in items)
                      const allItems = [...commentA.filter(i => i.comment_id === cid), ...commentB.filter(i => i.comment_id === cid)]
                      const authorFromItems = allItems.find(i => i.author)?.author
                      const commentByAuthor = !comment && authorFromItems
                        ? threadContent?.comments?.find(c => c.author === authorFromItems)
                        : null
                      const resolved = comment || commentByAuthor
                      const ca = commentA.filter(i => i.comment_id === cid)
                      const cb = commentB.filter(i => i.comment_id === cid)
                      return {
                        key: cid,
                        label: (
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                            <Text style={{ fontSize: 11, color: '#555', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {resolved ? (resolved.body || '').slice(0, 100) : `Comment ${cid}`}
                              {resolved?.body?.length > 100 ? '…' : ''}
                            </Text>
                            <Space size={4} style={{ flexShrink: 0 }} wrap={false}>
                              {ca.length > 0 && <Tag style={{ fontSize: 10, whiteSpace: 'nowrap' }} color={(ca[0].score || 0) < 0 ? 'red' : 'green'}>
                                {detailPair?.a}: {ca[0].score?.toFixed(2)}
                              </Tag>}
                              {cb.length > 0 && <Tag style={{ fontSize: 10, whiteSpace: 'nowrap' }} color={(cb[0].score || 0) < 0 ? 'red' : 'green'}>
                                {detailPair?.b}: {cb[0].score?.toFixed(2)}
                              </Tag>}
                            </Space>
                          </div>
                        ),
                        children: (
                          <div>
                            {resolved && (
                              <div style={{ fontSize: 12, lineHeight: 1.5, whiteSpace: 'pre-wrap', marginBottom: 8,
                                padding: 8, background: '#fafafa', borderRadius: 4 }}>
                                {resolved.author && <Text type="secondary" style={{ fontSize: 10 }}>u/{resolved.author} · score {resolved.score}</Text>}
                                <div style={{ marginTop: 4 }}>{resolved.body}</div>
                              </div>
                            )}
                            <Text type="secondary" style={{ fontSize: 10, display: 'block', marginBottom: 4 }}>Entity mentions:</Text>
                            {ca.map((item, i) => <div key={`ca${i}`}>{renderSentiment(item, detailPair?.a)}</div>)}
                            {cb.map((item, i) => <div key={`cb${i}`}>{renderSentiment(item, detailPair?.b)}</div>)}
                          </div>
                        ),
                      }
                    })} />
                </>
              )}

            </div>
          )
        })()}
        </Spin>
      </Drawer>

      {/* Chat History Modal */}
      <Modal open={historyOpen} onCancel={() => setHistoryOpen(false)} footer={null}
        width={700} title="Co-Mention Q&A History">
        <List dataSource={history} renderItem={item => (
          <List.Item>
            <div style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text strong style={{ fontSize: 13 }}>{item.question}</Text>
                <Text type="secondary" style={{ fontSize: 10 }}>
                  {item.created_at ? new Date(item.created_at).toLocaleString() : ''}
                </Text>
              </div>
              {item.filters?.entities && (
                <div style={{ marginBottom: 4 }}>
                  {item.filters.entities.map(e => <Tag key={e} style={{ fontSize: 10 }}>{e}</Tag>)}
                  <Tag color="blue" style={{ fontSize: 10 }}>{item.filters.level}</Tag>
                  <Tag style={{ fontSize: 10 }}>{item.filters.excerpt_count} excerpts</Tag>
                </div>
              )}
              <Paragraph style={{ fontSize: 12, margin: 0 }}
                ellipsis={{ rows: 4, expandable: true, symbol: 'Show more' }}>
                <VerifiedQuoteRenderer text={item.answer} />
              </Paragraph>
            </div>
          </List.Item>
        )} locale={{ emptyText: 'No chat history yet' }} />
      </Modal>

      {/* Pair Chat History Modal */}
      <Modal open={pairHistoryOpen} onCancel={() => setPairHistoryOpen(false)} footer={null}
        width={700} title={`AI Chat History: ${detailPair?.a} × ${detailPair?.b}`}>
        <List dataSource={pairChatHistory} renderItem={item => (
          <List.Item>
            <div style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text strong style={{ fontSize: 13 }}>{item.question}</Text>
                <Text type="secondary" style={{ fontSize: 10 }}>
                  {item.created_at ? new Date(item.created_at).toLocaleString() : ''}
                </Text>
              </div>
              {item.filters && (
                <div style={{ marginBottom: 4 }}>
                  <Tag color="blue" style={{ fontSize: 10 }}>{item.filters.level || 'post'}</Tag>
                  <Tag style={{ fontSize: 10 }}>{item.filters.excerpt_count || 0} excerpts</Tag>
                </div>
              )}
              <Paragraph style={{ fontSize: 12, margin: 0 }}
                ellipsis={{ rows: 4, expandable: true, symbol: 'Show more' }}>
                <VerifiedQuoteRenderer text={item.answer} />
              </Paragraph>
            </div>
          </List.Item>
        )} locale={{ emptyText: 'No pair chat history yet' }} />
      </Modal>
    </Spin>
  )
}
