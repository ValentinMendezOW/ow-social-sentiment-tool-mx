/**
 * Phrase Co-Mention — 4-layer cascading drill-down with entity/subreddit/topic filters.
 * Each layer's data is loaded lazily based on parent selections and sidebar filters.
 */
import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { Card, Spin, Select, Space, Tag, Empty, Checkbox, Row, Col, Typography, Button, Collapse,
  Input, Table, Divider, Tooltip } from 'antd'
import { ApartmentOutlined, BulbOutlined, ReloadOutlined, LinkOutlined, SearchOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import VerifiedQuoteRenderer from '../utils/VerifiedQuoteRenderer'
import useAvailableModels from '../utils/useAvailableModels'

const { Text } = Typography

// AI_MODELS populated dynamically from backend

const LAYER_OPTIONS = [
  { value: 'words', label: 'Organic Words' },
  { value: 'phrases', label: 'Organic Phrases' },
  { value: 'topics', label: 'Pre-defined Topics' },
]

const LAYER_COLORS = ['#d4a843', '#4a90d9', '#5b8c5a', '#9b59b6']

function LayerColumn({ items, loading, color, selected, onSelect }) {
  if (loading) return <div style={{ textAlign: 'center', padding: 40 }}><Spin /></div>
  if (!items?.length) return <Empty description="No co-occurring items" style={{ padding: 20 }} />

  return (
    <div style={{ maxHeight: 550, overflowY: 'auto' }}>
      {items.map(item => {
        const isSelected = selected?.value === item.value
        return (
          <div key={item.value}
            onClick={() => onSelect(item)}
            style={{
              padding: '8px 12px', marginBottom: 4, borderRadius: 4, cursor: 'pointer',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              background: isSelected ? color : '#fafafa',
              color: isSelected ? '#fff' : '#333',
              border: `1px solid ${isSelected ? color : '#eee'}`,
              fontWeight: isSelected ? 600 : 400,
              transition: 'all 0.15s',
            }}>
            <span style={{ fontSize: 13 }}>{item.value}</span>
            <Tag style={{ background: isSelected ? 'rgba(255,255,255,0.3)' : undefined }}>{item.count}</Tag>
          </div>
        )
      })}
    </div>
  )
}

export default function CoMentionDrilldown() {
  const { filters, projectId, runId } = useOutletContext()
  const { raw: AI_MODELS, defaultModel: defaultAIModel } = useAvailableModels('gpt-5.4-mini')

  // ── Sidebar filter data ──
  const [entities, setEntities] = useState([])
  const [subreddits, setSubreddits] = useState([])
  const [topicsList, setTopicsList] = useState([])
  // Selected sidebar filters
  const [selEntity, setSelEntity] = useState(null)
  const [selSubs, setSelSubs] = useState([])
  const [selTopics, setSelTopics] = useState([])

  // ── Layer state ──
  const [layerTypes, setLayerTypes] = useState(['words', 'topics', 'phrases', 'words'])
  const [layers, setLayers] = useState([[], [], [], []])
  const [loading, setLoading] = useState([false, false, false, false])
  const [selected, setSelected] = useState([null, null, null, null])

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})

  // AI Summary state
  const [summaryData, setSummaryData] = useState(null)
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryModel, setSummaryModel] = useState('gpt-5.4-mini')
  const [summaryQuestion, setSummaryQuestion] = useState('')
  const [requestQuotes, setRequestQuotes] = useState(false)

  // Intersection posts viewer
  const [postsData, setPostsData] = useState({ total: 0, posts: [] })
  const [postsLoading, setPostsLoading] = useState(false)
  const [postsPage, setPostsPage] = useState(1)
  const postsPageSize = 50

  useEffect(() => {
    if (AI_MODELS.length && !AI_MODELS.includes(summaryModel)) {
      setSummaryModel(AI_MODELS[0])
    }
  }, [AI_MODELS, summaryModel])

  // Ref to avoid stale closure when loading layers after selection
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const layerTypesRef = useRef(layerTypes)
  layerTypesRef.current = layerTypes

  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  // ── Build current selection's filter combo (for AI summary) ──
  const activeFilters = useMemo(() => {
    const sel = selectedRef.current
    const types = layerTypesRef.current
    const filters = []
    for (let i = 0; i < 4; i++) {
      if (sel[i]) filters.push({ type: types[i], value: sel[i].value })
    }
    return filters
  }, [selected, layerTypes])

  const filtersKey = useMemo(() => {
    if (!activeFilters.length) return null
    const canonical = JSON.stringify({
      filters: [...activeFilters].sort((a, b) => a.type.localeCompare(b.type) || a.value.localeCompare(b.value)),
      entity: selEntity || '',
    })
    // Simple hash for display/cache key — actual key computed server-side
    let h = 0
    for (let i = 0; i < canonical.length; i++) { h = ((h << 5) - h + canonical.charCodeAt(i)) | 0 }
    return Math.abs(h).toString(36)
  }, [activeFilters, selEntity])

  // ── Reset summary & posts when selection changes ──
  useEffect(() => {
    setSummaryData(null)
    setPostsData({ total: 0, posts: [] })
    setPostsPage(1)
  }, [filtersKey, runId])

  // ── Load intersection posts ──
  useEffect(() => {
    if (!activeFilters.length || !runId) { setPostsData({ total: 0, posts: [] }); return }
    setPostsLoading(true)
    const sp = sidebarParams()
    api.get('/analysis/comention-drilldown-posts', {
      params: {
        project_id: projectId, run_id: runId,
        filters: JSON.stringify(activeFilters),
        entity_name: selEntity || undefined,
        subreddits: sp.subreddits || undefined,
        topics: sp.topics || undefined,
        page: postsPage, page_size: postsPageSize,
      }
    }).then(r => setPostsData(r.data || { total: 0, posts: [] }))
      .catch(() => setPostsData({ total: 0, posts: [] }))
      .finally(() => setPostsLoading(false))
  }, [filtersKey, runId, postsPage])

  const handleSummarize = async (forceRerun = false) => {
    if (!activeFilters.length || !runId) return
    setSummaryLoading(true)
    try {
      const payload = {
        project_id: projectId, run_id: runId,
        filters: activeFilters, entity: selEntity || null,
        model: summaryModel, force: forceRerun,
        request_quotes: requestQuotes,
        question: summaryQuestion || null,
      }
      const sp = sidebarParams()
      if (sp.subreddits) payload.subreddits = sp.subreddits
      if (sp.topics) payload.topics = sp.topics
      const r = await api.post('/analysis/comention-summary', payload, { timeout: 120000 })
      setSummaryData(r.data)
    } catch (e) {
      setSummaryData({ error: e.response?.data?.detail || 'Failed to generate summary' })
    } finally { setSummaryLoading(false) }
  }

  // ── Fetch sidebar filter data ──
  useEffect(() => {
    if (!runId) return
    api.get('/analysis/drilldown-entities', { params: { run_id: runId } })
      .then(r => setEntities(Array.isArray(r.data) ? r.data : []))
      .catch(() => setEntities([]))
    api.get('/analysis/pipeline-comention-subreddits', { params: { run_id: runId } })
      .then(r => {
        const list = Array.isArray(r.data) ? r.data : []
        setSubreddits(list)
        setSelSubs(list.map(s => s.name))
      }).catch(() => setSubreddits([]))
    api.get('/analysis/pipeline-comention-topics', { params: { run_id: runId } })
      .then(r => {
        const list = Array.isArray(r.data) ? r.data : []
        setTopicsList(list)
        setSelTopics(list.map(t => t.name))
      }).catch(() => setTopicsList([]))
  }, [runId])

  // Build the sidebar filter params to send with each request
  const sidebarParams = useCallback(() => {
    const p = {}
    if (selEntity) p.entity_name = selEntity
    if (selSubs.length > 0 && selSubs.length < subreddits.length) p.subreddits = selSubs.join(',')
    if (selTopics.length > 0 && selTopics.length < topicsList.length) p.topics = selTopics.join(',')
    return p
  }, [selEntity, selSubs, selTopics, subreddits, topicsList])

  const buildParentFilters = (upToLayer) => {
    const sel = selectedRef.current
    const types = layerTypesRef.current
    const filters = []
    for (let i = 0; i < upToLayer; i++) {
      if (sel[i]) filters.push({ type: types[i], value: sel[i].value })
    }
    return filters
  }

  // Track the latest request ID per layer to prevent stale data
  const requestIds = useRef([0, 0, 0, 0])

  const loadLayer = useCallback((layerIdx) => {
    const parentFilters = buildParentFilters(layerIdx)
    const reqId = ++requestIds.current[layerIdx]
    setLoading(prev => { const n = [...prev]; n[layerIdx] = true; return n })
    api.get('/analysis/comention-drilldown', {
      params: {
        project_id: projectId,
        layer_type: layerTypesRef.current[layerIdx],
        parent_filters: parentFilters.length ? JSON.stringify(parentFilters) : undefined,
        limit: 40, min_count: 3,
        ...(runId ? { run_id: runId } : {}),
        ...sidebarParams(),
      }
    }).then(r => {
      if (reqId !== requestIds.current[layerIdx]) return  // stale
      setLayers(prev => { const n = [...prev]; n[layerIdx] = Array.isArray(r.data) ? r.data : []; return n })
      setLoading(prev => { const n = [...prev]; n[layerIdx] = false; return n })
    }).catch(() => {
      if (reqId !== requestIds.current[layerIdx]) return
      setLayers(prev => { const n = [...prev]; n[layerIdx] = []; return n })
      setLoading(prev => { const n = [...prev]; n[layerIdx] = false; return n })
    })
  }, [runId, sidebarParams, projectId])

  // Load layer 0 when sidebar filters, type, or project changes
  useEffect(() => {
    if (projectId) {
      // Reset all selections
      setSelected([null, null, null, null])
      setLayers([[], [], [], []])
      loadLayer(0)
    }
  }, [layerTypes[0], projectId, selEntity, selSubs.length, selTopics.length])

  const handleSelect = (layerIdx, item) => {
    const newSelected = [...selected]
    // If clicking the already-selected item, open drawer
    if (newSelected[layerIdx]?.value === item.value) {
      const parentFilters = buildParentFilters(layerIdx)
      parentFilters.push({ type: layerTypes[layerIdx], value: item.value })
      const fp = {}
      for (const f of parentFilters) {
        if (f.type === 'words') fp.word = f.value
        else if (f.type === 'phrases') fp.phrase = f.value
        else fp.topic_name = f.value
      }
      if (selEntity) fp.entity_name = selEntity
      openDrawer(`Drill Down: ${parentFilters.map(f => f.value).join(' → ')}`, fp)
      return
    }

    newSelected[layerIdx] = item
    // Clear downstream
    for (let i = layerIdx + 1; i < 4; i++) {
      newSelected[i] = null
    }
    selectedRef.current = newSelected  // Update ref immediately to avoid stale closure
    setSelected(newSelected)

    // Clear downstream layers and load next
    setLayers(prev => {
      const n = [...prev]
      for (let i = layerIdx + 1; i < 4; i++) n[i] = []
      return n
    })
    if (layerIdx < 3) {
      setTimeout(() => loadLayer(layerIdx + 1), 30)
    }
  }

  const handleTypeChange = (layerIdx, newType) => {
    const newTypes = [...layerTypes]
    newTypes[layerIdx] = newType
    setLayerTypes(newTypes)
    const newSelected = [...selected]
    const newLayers = [...layers]
    for (let i = layerIdx; i < 4; i++) {
      newSelected[i] = null
      newLayers[i] = []
    }
    setSelected(newSelected)
    setLayers(newLayers)
  }

  return (
    <Spin spinning={false}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>
        <ApartmentOutlined style={{ marginRight: 8 }} />Phrase Co-Mention Analysis
      </div>

      <Row gutter={12}>
        {/* LEFT SIDEBAR — Filters */}
        <Col style={{ width: 200, flexShrink: 0 }}>
          <Card size="small" title="Entity" bodyStyle={{ maxHeight: 200, overflow: 'auto', padding: '4px 8px' }}
            extra={selEntity && <a style={{ fontSize: 10 }} onClick={() => setSelEntity(null)}>Clear</a>}>
            {entities.slice(0, 30).map(e => (
              <div key={e.name} style={{
                fontSize: 11, lineHeight: '24px', cursor: 'pointer', padding: '0 4px',
                borderRadius: 3,
                background: selEntity === e.name ? '#e6f4ff' : 'transparent',
                fontWeight: selEntity === e.name ? 600 : 400,
              }}
                onClick={() => setSelEntity(selEntity === e.name ? null : e.name)}>
                {e.name} <span style={{ color: '#999' }}>({e.count})</span>
              </div>
            ))}
            {entities.length === 0 && <Text type="secondary" style={{ fontSize: 11 }}>No pipeline data</Text>}
          </Card>

          <Card size="small" title="Subreddits" style={{ marginTop: 8 }}
            bodyStyle={{ maxHeight: 200, overflow: 'auto', padding: '4px 8px' }}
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

          <Card size="small" title="Topics" style={{ marginTop: 8 }}
            bodyStyle={{ maxHeight: 280, overflow: 'auto', padding: '4px 8px' }}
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

        {/* MAIN — 4-layer drill-down */}
        <Col flex="1" style={{ minWidth: 0 }}>
          <Card size="small">
            <div style={{ marginBottom: 12, fontSize: 13, color: '#888' }}>
              Click an item to drill deeper. Click a selected item again to view its posts.
              {selEntity && <Tag color="blue" style={{ marginLeft: 8 }}>Entity: {selEntity}</Tag>}
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              {[0, 1, 2, 3].map(i => (
                <div key={i} style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                    <Select value={layerTypes[i]} onChange={v => handleTypeChange(i, v)}
                      style={{ flex: 1 }} size="small" options={LAYER_OPTIONS} />
                    {i > 0 && !selected[i - 1] && (
                      <Tag color="default" style={{ fontSize: 11 }}>Select Layer {i}</Tag>
                    )}
                  </div>
                  {(i === 0 || selected[i - 1]) && (
                    <LayerColumn
                      items={layers[i]} loading={loading[i]}
                      color={LAYER_COLORS[i]} selected={selected[i]}
                      onSelect={item => handleSelect(i, item)}
                    />
                  )}
                </div>
              ))}
            </div>
          </Card>

          {/* AI Summary Card — visible when any item is selected */}
          {activeFilters.length > 0 && (
            <Card size="small" style={{ marginTop: 12 }}
              title={<span><BulbOutlined style={{ color: '#d4a843', marginRight: 6 }} />AI Summary</span>}
              extra={<Space size={4}>
                <Checkbox checked={requestQuotes} onChange={e => setRequestQuotes(e.target.checked)}>
                  <span style={{ fontSize: 11 }}>Verify quotes</span>
                </Checkbox>
                <Select size="small" value={summaryModel} onChange={setSummaryModel}
                  style={{ width: 120 }}
                  options={AI_MODELS.map(m => ({ value: m, label: m }))} />
                {summaryData && !summaryData.error && (
                  <Button size="small" icon={<ReloadOutlined />}
                    onClick={() => handleSummarize(true)} loading={summaryLoading}>
                    Re-run
                  </Button>
                )}
              </Space>}>
              <div style={{ marginBottom: 8 }}>
                <Space wrap size={4}>
                  {activeFilters.map((f, i) => (
                    <Tag key={i} color={f.type === 'words' ? 'gold' : f.type === 'phrases' ? 'blue' : 'green'}>
                      {f.type}: {f.value}
                    </Tag>
                  ))}
                  {selEntity && <Tag color="purple">entity: {selEntity}</Tag>}
                </Space>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                <Input.TextArea
                  value={summaryQuestion}
                  onChange={e => setSummaryQuestion(e.target.value)}
                  placeholder="(Optional) Ask a specific question about these posts, e.g. &quot;What are common frustrations with deposit features?&quot;"
                  autoSize={{ minRows: 1, maxRows: 3 }}
                  style={{ flex: 1, fontSize: 12 }}
                  onPressEnter={e => { if (!e.shiftKey) { e.preventDefault(); handleSummarize(summaryData ? true : false) } }}
                />
                <Button type="primary" onClick={() => handleSummarize(summaryData ? true : false)}
                  loading={summaryLoading} size="small" style={{ alignSelf: 'flex-end' }}>
                  {summaryData ? 'Re-run' : 'Generate'}
                </Button>
              </div>
              {summaryLoading && <Spin size="small" style={{ display: 'block', margin: '16px auto' }} />}
              {summaryData && !summaryData.error && (
                <div>
                  <div style={{ marginBottom: 8 }}>
                    <Space size={8}>
                      <Text type="secondary" style={{ fontSize: 11 }}>
                        {summaryData.post_count} posts · {summaryData.model_used}
                      </Text>
                      {summaryData.created_at && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {summaryData.created_at?.slice(0, 16)}
                        </Text>
                      )}
                      {summaryData.cached && <Tag color="default" style={{ fontSize: 10 }}>cached</Tag>}
                    </Space>
                  </div>
                  <div style={{ fontSize: 13, lineHeight: '1.6' }}>
                    <VerifiedQuoteRenderer text={summaryData.summary} />
                  </div>
                </div>
              )}
              {summaryData?.error && (
                <Text type="danger" style={{ fontSize: 12 }}>{summaryData.error}</Text>
              )}
            </Card>
          )}

          {/* Posts in intersection */}
          {activeFilters.length > 0 && (
            <Card size="small" style={{ marginTop: 12 }}
              title={<span><SearchOutlined style={{ marginRight: 6 }} />Posts ({postsData.total})</span>}>
              <Table
                dataSource={postsData.posts} rowKey="id" size="small"
                loading={postsLoading}
                pagination={{
                  current: postsPage, pageSize: postsPageSize, total: postsData.total,
                  showSizeChanger: false, onChange: p => setPostsPage(p), size: 'small',
                  showTotal: t => `${t} posts`,
                }}
                columns={[
                  {
                    title: 'Title', dataIndex: 'title', ellipsis: true,
                    render: (t, r) => (
                      <a href={r.source_url} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>
                        {t || r.snippet?.slice(0, 60) || '(no title)'}
                      </a>
                    ),
                  },
                  { title: 'Sub', dataIndex: 'subreddit', width: 110,
                    render: v => v ? <Tag style={{ fontSize: 10 }}>r/{v}</Tag> : '—' },
                  {
                    title: 'Sent.', dataIndex: 'sentiment_label', width: 80,
                    render: s => s ? <Tag color={
                      s === 'positive' ? 'green' : s === 'negative' ? 'red' : 'default'
                    } style={{ fontSize: 10 }}>{s}</Tag> : '—',
                  },
                  { title: 'Score', dataIndex: 'score', width: 55, align: 'right' },
                  { title: 'Date', dataIndex: 'date', width: 90, render: v => v?.split('T')[0] || '—' },
                  {
                    title: '', key: 'link', width: 30,
                    render: (_, r) => r.source_url
                      ? <a href={r.source_url} target="_blank" rel="noreferrer"><LinkOutlined /></a> : null,
                  },
                ]}
                expandable={{
                  expandedRowRender: r => (
                    <Typography.Paragraph style={{ fontSize: 12, maxHeight: 200, overflow: 'auto', margin: 0 }}>
                      {r.snippet || 'No content'}
                    </Typography.Paragraph>
                  ),
                }}
              />
            </Card>
          )}
        </Col>
      </Row>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
