import { useEffect, useState, useCallback, useMemo } from 'react'
import { Card, Spin, Tag, Button, Select, Input, Radio, Space, Checkbox, Typography, Collapse, Modal, Table, message, Tooltip, Badge, Drawer, Divider } from 'antd'
import { ThunderboltOutlined, SearchOutlined, ClearOutlined, EditOutlined, EyeOutlined, DownOutlined, RightOutlined, UnorderedListOutlined } from '@ant-design/icons'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text, Paragraph } = Typography
const { TextArea } = Input

const DEFAULT_PROMPT = `Analyze these social media posts and identify:
1. **Intent**: What are users trying to accomplish or express? (e.g., seeking help, complaining, comparing alternatives, praising, asking questions)
2. **Theme**: What recurring themes or topics emerge? (e.g., customer service issues, pricing concerns, product quality, mobile app experience)
3. **Key Claims**: What specific factual claims or assertions are users making? (e.g., "fees are too high", "app crashes frequently", "customer service is unresponsive")

For each category, group similar insights together and track which posts support each insight.`

const CAT_COLORS = ['#1677ff', '#52c41a', '#fa8c16', '#eb2f96', '#722ed1', '#13c2c2', '#faad14', '#2f54eb']

function FilterLabel({ filters }) {
  const parts = []
  if (filters.subreddits?.length) parts.push(`r/${filters.subreddits.join(', r/')}`)
  if (filters.entities?.length) parts.push(`Entity: ${filters.entities.join(', ')}`)
  if (filters.topics?.length) parts.push(`Topics: ${filters.topics.join(', ')}`)
  if (filters.search_term) parts.push(`Search: "${filters.search_term}"`)
  if (filters.source_level && filters.source_level !== 'all') parts.push(`Level: ${filters.source_level}`)
  if (filters.date_from || filters.date_to) parts.push(`Date: ${filters.date_from || '...'} → ${filters.date_to || '...'}`)
  return parts.length ? (
    <span style={{ fontSize: 11, color: '#666' }}>{parts.join(' · ')}</span>
  ) : (
    <span style={{ fontSize: 11, color: '#999' }}>No filters</span>
  )
}

function PostsModal({ open, onClose, postIds }) {
  const [posts, setPosts] = useState([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open || !postIds?.length) { setPosts([]); return }
    setLoading(true)
    api.get('/analysis/insights-posts', { params: { post_ids: postIds.slice(0, 100).join(',') } })
      .then(r => setPosts(r.data || []))
      .catch(() => setPosts([]))
      .finally(() => setLoading(false))
  }, [open, postIds])

  return (
    <Modal title={`Posts (${postIds?.length || 0})`} open={open} onCancel={onClose} footer={null}
      width={800} styles={{ body: { maxHeight: 500, overflow: 'auto' } }}>
      <Spin spinning={loading}>
        <Table dataSource={posts} rowKey="id" size="small" pagination={{ pageSize: 10 }}
          columns={[
            { title: 'ID', dataIndex: 'id', width: 50 },
            { title: 'Subreddit', dataIndex: 'subreddit', width: 100, render: v => v ? `r/${v}` : '' },
            { title: 'Title', dataIndex: 'title', ellipsis: true },
            { title: 'Date', dataIndex: 'source_created_date', width: 100, render: v => v?.slice(0, 10) },
            { title: '', key: 'link', width: 40,
              render: (_, r) => r.source_url ? <a href={r.source_url} target="_blank" rel="noreferrer">↗</a> : null },
          ]}
          expandable={{
            expandedRowRender: r => (
              <Paragraph style={{ fontSize: 12, maxHeight: 200, overflow: 'auto', margin: 0 }}>
                {r.snippet || 'No content available'}
              </Paragraph>
            ),
          }}
        />
      </Spin>
    </Modal>
  )
}

function InsightItem({ insight, color }) {
  const [showPosts, setShowPosts] = useState(false)
  const postIds = insight.posts || []
  return (
    <>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 0',
        borderBottom: '1px solid #f5f5f5' }}>
        <div style={{ flex: 1 }}>
          <Text style={{ fontSize: 13 }}>{insight.insight}</Text>
        </div>
        <Tooltip title="View supporting posts">
          <Button size="small" type="text"
            icon={<EyeOutlined />}
            onClick={() => setShowPosts(true)}
            style={{ color }}>
            {postIds.length}
          </Button>
        </Tooltip>
      </div>
      <PostsModal open={showPosts} onClose={() => setShowPosts(false)} postIds={postIds} />
    </>
  )
}

function RunBox({ run, defaultOpen }) {
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(defaultOpen)

  const loadDetail = useCallback(() => {
    if (detail) return
    setLoading(true)
    api.get(`/analysis/insights-run-detail/${run.id}`)
      .then(r => setDetail(r.data))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [run.id, detail])

  useEffect(() => {
    if (open && !detail) loadDetail()
  }, [open, detail, loadDetail])

  const categories = detail?.categories || run.categories || []
  const result = detail?.result || {}
  const ts = run.created_at?.replace('T', ' ').slice(0, 19)

  return (
    <Card size="small" style={{ marginBottom: 8, borderLeft: `3px solid ${run.status === 'done' ? '#52c41a' : '#ff4d4f'}` }}
      bodyStyle={{ padding: open ? '8px 12px' : 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: open ? 0 : '8px 12px', cursor: 'pointer' }}
        onClick={() => setOpen(!open)}>
        {open ? <DownOutlined style={{ fontSize: 10 }} /> : <RightOutlined style={{ fontSize: 10 }} />}
        <div style={{ flex: 1 }}>
          <Space size={4} wrap>
            {categories.map((c, i) => (
              <Tag key={c} color={CAT_COLORS[i % CAT_COLORS.length]} style={{ margin: 0, fontSize: 11 }}>{c}</Tag>
            ))}
          </Space>
          <div style={{ marginTop: 2 }}>
            <FilterLabel filters={run.filters || {}} />
          </div>
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <Text type="secondary" style={{ fontSize: 11 }}>{ts}</Text><br/>
          <Text type="secondary" style={{ fontSize: 11 }}>{run.post_count} posts · {run.model_used}</Text>
        </div>
      </div>
      {open && (
        <Spin spinning={loading}>
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {categories.map((cat, ci) => {
              const items = result[cat] || []
              const sorted = [...items].sort((a, b) => (b.posts?.length || 0) - (a.posts?.length || 0))
              return (
                <Card key={cat} size="small"
                  title={<span style={{ color: CAT_COLORS[ci % CAT_COLORS.length], fontWeight: 600 }}>
                    {cat.replace(/_/g, ' ')} <Badge count={sorted.length} style={{ backgroundColor: CAT_COLORS[ci % CAT_COLORS.length] }} />
                  </span>}>
                  {sorted.length ? sorted.map((item, j) => (
                    <InsightItem key={j} insight={item} color={CAT_COLORS[ci % CAT_COLORS.length]} />
                  )) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>No insights in this category</Text>
                  )}
                </Card>
              )
            })}
          </div>
        </Spin>
      )}
    </Card>
  )
}

export default function Insights() {
  const { filters, projectId, runId, runs } = useOutletContext()
  const [filterData, setFilterData] = useState({ subreddits: [], topics: [], entities: [] })
  const [filterLoading, setFilterLoading] = useState(false)

  // Slice filters
  const [selectedSubs, setSelectedSubs] = useState([])
  const [selectedTopics, setSelectedTopics] = useState([])
  const [selectedEntities, setSelectedEntities] = useState([])
  const [searchTerm, setSearchTerm] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [sourceLevel, setSourceLevel] = useState('all')

  // Prompt
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT)
  const [promptEditing, setPromptEditing] = useState(false)
  const [model, setModel] = useState('gpt-5.4-mini')

  // Runs
  const [pastRuns, setPastRuns] = useState([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)

  // Post count tally
  const [matchCount, setMatchCount] = useState(null)
  const [matchCountLoading, setMatchCountLoading] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerPosts, setDrawerPosts] = useState([])
  const [drawerLoading, setDrawerLoading] = useState(false)

  const currentRun = useMemo(() => (runs || []).find(r => r.id === runId), [runs, runId])
  const hasConsolidated = currentRun?.has_consolidated_tags === 1
  const [useConsolidated, setUseConsolidated] = useState(false)

  const dateParams = useMemo(() => {
    const p = {}
    if (filters.dateRange?.length === 2) {
      p.date_from = filters.dateRange[0].format('YYYY-MM-DD')
      p.date_to = filters.dateRange[1].format('YYYY-MM-DD')
    }
    return p
  }, [filters.dateRange])

  // Load sidebar filters
  useEffect(() => {
    if (!runId) return
    setFilterLoading(true)
    api.get('/analysis/insights-filters', { params: { run_id: runId } })
      .then(r => setFilterData(r.data || { subreddits: [], topics: [], entities: [] }))
      .catch(() => {})
      .finally(() => setFilterLoading(false))
  }, [runId])

  // Load past runs
  useEffect(() => {
    if (!runId) return
    setRunsLoading(true)
    api.get('/analysis/insights-runs', { params: { run_id: runId } })
      .then(r => setPastRuns(r.data || []))
      .catch(() => setPastRuns([]))
      .finally(() => setRunsLoading(false))
  }, [runId])

  // Fetch matching post count when filters change
  useEffect(() => {
    if (!runId) { setMatchCount(null); return }
    const timer = setTimeout(() => {
      setMatchCountLoading(true)
      api.post('/analysis/insights-count', {
        run_id: runId,
        filters: {
          subreddits: selectedSubs,
          topics: selectedTopics,
          entities: selectedEntities,
          search_term: searchTerm,
          source_level: sourceLevel,
          use_consolidated: useConsolidated,
          ...dateParams,
        },
      }).then(r => setMatchCount(r.data?.count ?? 0))
        .catch(() => setMatchCount(null))
        .finally(() => setMatchCountLoading(false))
    }, 300)
    return () => clearTimeout(timer)
  }, [runId, selectedSubs, selectedTopics, selectedEntities, searchTerm, sourceLevel, useConsolidated, dateParams])

  const openDrawer = () => {
    if (!runId) return
    setDrawerOpen(true)
    setDrawerLoading(true)
    api.post('/analysis/insights-count', {
      run_id: runId,
      include_posts: true,
      limit: 200,
      filters: {
        subreddits: selectedSubs,
        topics: selectedTopics,
        entities: selectedEntities,
        search_term: searchTerm,
        source_level: sourceLevel,
        use_consolidated: useConsolidated,
        ...dateParams,
      },
    }).then(r => {
      setDrawerPosts(r.data?.posts || [])
      setMatchCount(r.data?.count ?? 0)
    }).catch(() => setDrawerPosts([]))
      .finally(() => setDrawerLoading(false))
  }

  const activeFilters = []
  if (selectedSubs.length) activeFilters.push(`Subreddits: ${selectedSubs.join(', ')}`)
  if (selectedEntities.length) activeFilters.push(`Entities: ${selectedEntities.join(', ')}`)
  if (selectedTopics.length) activeFilters.push(`Topics: ${selectedTopics.join(', ')}`)
  if (searchTerm) activeFilters.push(`Search: "${searchTerm}"`)

  const clearFilters = () => {
    setSelectedSubs([])
    setSelectedTopics([])
    setSelectedEntities([])
    setSearchTerm('')
    setSearchInput('')
  }

  const runAnalysis = async () => {
    if (!runId) return
    setAnalyzing(true)
    try {
      const body = {
        run_id: runId,
        prompt,
        model,
        filters: {
          subreddits: selectedSubs,
          topics: selectedTopics,
          entities: selectedEntities,
          search_term: searchTerm,
          source_level: sourceLevel,
          use_consolidated: useConsolidated,
          ...dateParams,
        },
      }
      const r = await api.post('/analysis/insights-analyze', body, { timeout: 300000 })
      message.success(`Analysis complete — ${r.data.categories?.length || 0} categories, ${r.data.post_count} posts`)
      // Refresh runs list
      const runsR = await api.get('/analysis/insights-runs', { params: { run_id: runId } })
      setPastRuns(runsR.data || [])
    } catch (e) {
      message.error(e.response?.data?.detail || 'Analysis failed')
    } finally {
      setAnalyzing(false)
    }
  }

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Filter sidebar */}
      <div style={{ width: 240, flexShrink: 0 }}>
        <Card size="small" title="Slice Filters" bodyStyle={{ padding: '8px 12px' }} loading={filterLoading}>
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Source Level</Text>
          <Radio.Group size="small" value={sourceLevel} onChange={e => setSourceLevel(e.target.value)}
            style={{ marginBottom: 12 }}>
            <Radio.Button value="all">All</Radio.Button>
            <Radio.Button value="post">Posts</Radio.Button>
            <Radio.Button value="comment">Comments</Radio.Button>
          </Radio.Group>

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Search in Text</Text>
          <Input.Search size="small" placeholder="e.g. fees, mobile app..."
            value={searchInput} onChange={e => setSearchInput(e.target.value)}
            onSearch={v => setSearchTerm(v)} allowClear onClear={() => setSearchTerm('')}
            style={{ marginBottom: 12 }} />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Subreddits ({filterData.subreddits?.length || 0})
          </Text>
          <Select mode="multiple" size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All subreddits" value={selectedSubs} onChange={setSelectedSubs}
            maxTagCount={2}
            options={(filterData.subreddits || []).map(s => ({ value: s.name, label: `r/${s.name} (${s.count})` }))}
            allowClear />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Topics ({filterData.topics?.length || 0})
            {hasConsolidated && (
              <Checkbox checked={useConsolidated} onChange={e => setUseConsolidated(e.target.checked)}
                style={{ marginLeft: 8, fontSize: 10 }}>consolidated</Checkbox>
            )}
          </Text>
          <Select mode="multiple" size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All topics" value={selectedTopics} onChange={setSelectedTopics}
            maxTagCount={2}
            options={(filterData.topics || []).slice(0, 40).map(t => ({ value: t.name, label: `${t.name} (${t.count})` }))}
            allowClear />

          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Entities ({filterData.entities?.length || 0})
          </Text>
          <Select mode="multiple" size="small" style={{ width: '100%', marginBottom: 12 }}
            placeholder="All entities" value={selectedEntities} onChange={setSelectedEntities}
            maxTagCount={2}
            options={(filterData.entities || []).slice(0, 40).map(e => ({ value: e.name, label: `${e.name} (${e.count})` }))}
            allowClear />

          {activeFilters.length > 0 && (
            <Button size="small" icon={<ClearOutlined />} onClick={clearFilters} block>Clear All</Button>
          )}
        </Card>

        {/* Post count tally */}
        <Card size="small" bodyStyle={{ padding: '8px 12px', textAlign: 'center' }}>
          {matchCountLoading ? (
            <Spin size="small" />
          ) : matchCount !== null ? (
            <div>
              <Text strong style={{ fontSize: 20, color: matchCount > 0 ? '#1677ff' : '#ff4d4f' }}>{matchCount}</Text>
              <Text type="secondary" style={{ fontSize: 12, display: 'block' }}>posts match filters</Text>
              {matchCount > 0 && (
                <Button size="small" type="link" icon={<UnorderedListOutlined />}
                  onClick={openDrawer} style={{ marginTop: 4 }}>
                  Preview Posts
                </Button>
              )}
            </div>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>Select filters to see matching posts</Text>
          )}
        </Card>
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ fontWeight: 600, fontSize: 16 }}>Insights Analyzer</div>
          <Space>
            {activeFilters.length > 0 && (
              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                {activeFilters.map((f, i) => <Tag key={i} color="blue" style={{ fontSize: 11 }}>{f}</Tag>)}
              </div>
            )}
            <ExportHtmlButton page="insights" params={{ run_id: runId, project_id: projectId }} />
          </Space>
        </div>

        {/* Prompt + run controls */}
        <Card size="small" style={{ marginBottom: 16 }}
          title={<span>Analysis Prompt <Button size="small" type="text" icon={<EditOutlined />}
            onClick={() => setPromptEditing(!promptEditing)} style={{ marginLeft: 4 }} /></span>}
          extra={
            <Space>
              <Select size="small" value={model} onChange={setModel} style={{ width: 140 }}
                options={[
                  { value: 'gpt-4.1-nano', label: 'gpt-4.1-nano' },
                  { value: 'gpt-4.1-mini', label: 'gpt-4.1-mini' },
                  { value: 'gpt-4.1', label: 'gpt-4.1' },
                  { value: 'gpt-5-mini', label: 'gpt-5-mini' },
                  { value: 'gpt-5.4-mini', label: 'gpt-5.4-mini' },
                  { value: 'gpt-5.1', label: 'gpt-5.1' },
                ]} />
              <Button type="primary" icon={<ThunderboltOutlined />}
                loading={analyzing} disabled={!runId}
                onClick={runAnalysis}>
                Analyze
              </Button>
            </Space>
          }>
          {promptEditing ? (
            <TextArea value={prompt} onChange={e => setPrompt(e.target.value)}
              rows={8} style={{ fontFamily: 'monospace', fontSize: 12 }} />
          ) : (
            <Paragraph style={{ fontSize: 12, whiteSpace: 'pre-wrap', margin: 0, color: '#555', maxHeight: 120, overflow: 'auto' }}>
              {prompt}
            </Paragraph>
          )}
        </Card>

        {/* Past runs */}
        <Spin spinning={runsLoading || analyzing}>
          <div style={{ marginBottom: 8, fontWeight: 500, fontSize: 14 }}>
            Analysis Runs ({pastRuns.length})
          </div>
          {pastRuns.length === 0 && !runsLoading && !analyzing && (
            <Card size="small" style={{ textAlign: 'center', color: '#999', padding: 24 }}>
              No insight runs yet. Configure your prompt and filters, then click Analyze.
            </Card>
          )}
          {pastRuns.map((run, i) => (
            <RunBox key={run.id} run={run} defaultOpen={i === 0} />
          ))}
        </Spin>
      </div>

      {/* Posts preview drawer */}
      <Drawer title={`Matching Posts (${matchCount ?? 0})`} open={drawerOpen}
        onClose={() => setDrawerOpen(false)} width={700}>
        <Spin spinning={drawerLoading}>
          <Table dataSource={drawerPosts} rowKey="id" size="small"
            pagination={{ pageSize: 15, showSizeChanger: false, showTotal: t => `${t} posts` }}
            columns={[
              { title: 'ID', dataIndex: 'id', width: 50 },
              { title: 'Subreddit', dataIndex: 'subreddit', width: 110, render: v => v ? `r/${v}` : '' },
              { title: 'Title', dataIndex: 'title', ellipsis: true },
              { title: 'Score', dataIndex: 'score', width: 55, sorter: (a, b) => (a.score || 0) - (b.score || 0) },
              { title: 'Date', dataIndex: 'source_created_date', width: 95, render: v => v?.slice(0, 10),
                sorter: (a, b) => (a.source_created_date || '').localeCompare(b.source_created_date || '') },
              { title: '', key: 'link', width: 35,
                render: (_, r) => r.source_url ? <a href={r.source_url} target="_blank" rel="noreferrer">↗</a> : null },
            ]}
            expandable={{
              expandedRowRender: r => (
                <Paragraph style={{ fontSize: 12, maxHeight: 200, overflow: 'auto', margin: 0 }}>
                  {r.snippet || 'No content available'}
                </Paragraph>
              ),
            }}
          />
        </Spin>
      </Drawer>
    </div>
  )
}
