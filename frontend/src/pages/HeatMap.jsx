import { useEffect, useState, useMemo, useCallback } from 'react'
import { Card, Spin, Select, Space, Button, Checkbox, Tag, Typography, Drawer, Table,
  Empty, Input, Radio, Tooltip, Divider, Badge, message, Collapse, List, Modal } from 'antd'
import { DownloadOutlined, BulbOutlined, ReloadOutlined, SearchOutlined,
  ThunderboltOutlined, LinkOutlined, RobotOutlined, SendOutlined, HistoryOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import { downloadCSV } from '../utils/csvExport'
import ExportHtmlButton from '../components/ExportHtmlButton'
import VerifiedQuoteRenderer from '../utils/VerifiedQuoteRenderer'

const { Text, Paragraph } = Typography
const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'orange' }
const MODEL_OPTIONS = ['gpt-4.1-mini', 'gpt-5-mini', 'gpt-5.4-mini', 'gpt-5.1']

export default function HeatMap() {
  const { filters, projectId, runId, runs, project } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ x_axis: [], y_axis: [], matrix: [], metric: 'avg_score' })
  const [xMode, setXMode] = useState('consolidated_tags')
  const [metric, setMetric] = useState('avg_score')
  const [sourceLevel, setSourceLevel] = useState('all')

  // Entity filter
  const entityOptions = useMemo(() => {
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

  const [selectedEntities, setSelectedEntities] = useState([])
  const [entityFilterAll, setEntityFilterAll] = useState(true)

  // Consolidated tags availability
  const currentRun = useMemo(() => (runs || []).find(r => r.id === runId), [runs, runId])
  const hasConsolidated = currentRun?.has_consolidated_tags === 1

  // Auto-select all entities when options load
  useEffect(() => {
    if (entityOptions.length && entityFilterAll) {
      setSelectedEntities(entityOptions)
    }
  }, [entityOptions])

  // If consolidated tags not available, fall back to topics
  useEffect(() => {
    if (xMode === 'consolidated_tags' && !hasConsolidated) {
      setXMode('topics')
    }
  }, [hasConsolidated])

  // Drawer state
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerEntity, setDrawerEntity] = useState('')
  const [drawerTopic, setDrawerTopic] = useState('')
  const [drawerTitle, setDrawerTitle] = useState('')

  // AI insight
  const [cellInsight, setCellInsight] = useState(null)
  const [insightLoading, setInsightLoading] = useState(false)
  const [insightModel, setInsightModel] = useState('gpt-5.4-mini')

  // Posts in drawer
  const [drawerPosts, setDrawerPosts] = useState({ total: 0, posts: [] })
  const [drawerPostsLoading, setDrawerPostsLoading] = useState(false)
  const [drawerPage, setDrawerPage] = useState(1)
  const [drawerSort, setDrawerSort] = useState('date')
  const [drawerSentimentFilter, setDrawerSentimentFilter] = useState('')
  const [drawerKeyword, setDrawerKeyword] = useState('')
  const drawerPageSize = 15

  // All cached insights for indicators
  const [allInsights, setAllInsights] = useState({})

  // Batch generate state
  const [batchGenerating, setBatchGenerating] = useState(false)
  const [batchResult, setBatchResult] = useState(null)
  const [entityScope, setEntityScope] = useState('all')

  // AI chat state
  const [chatQuestion, setChatQuestion] = useState('')
  const [chatLoading, setChatLoading] = useState(false)
  const [chatResult, setChatResult] = useState(null)
  const [chatModel, setChatModel] = useState('gpt-5.4-mini')
  const [chatRequestQuotes, setChatRequestQuotes] = useState(false)
  const [chatHistory, setChatHistory] = useState([])
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false)

  // Thread detail drawer (RIGHT side)
  const [selectedThread, setSelectedThread] = useState(null)
  const [threadContent, setThreadContent] = useState(null)
  const [threadContentLoading, setThreadContentLoading] = useState(false)

  // Fetch thread content when selectedThread changes
  useEffect(() => {
    if (!selectedThread?.source_url || !projectId) { setThreadContent(null); return }
    setThreadContentLoading(true)
    api.get('/analysis/thread-content', { params: { source_url: selectedThread.source_url, project_id: projectId } })
      .then(r => setThreadContent(r.data))
      .catch(() => setThreadContent(null))
      .finally(() => setThreadContentLoading(false))
  }, [selectedThread?.source_url, projectId])

  // Load chat history when cell drawer opens
  useEffect(() => {
    if (!drawerOpen || !drawerEntity || !drawerTopic || !runId) { setChatHistory([]); return }
    api.get('/analysis/heatmap-cell-chat-history', {
      params: { project_id: projectId, run_id: runId, entity: drawerEntity, topic: drawerTopic }
    }).then(r => setChatHistory(r.data || []))
      .catch(() => setChatHistory([]))
  }, [drawerOpen, drawerEntity, drawerTopic, runId])

  const handleChatSubmit = () => {
    if (!chatQuestion.trim() || chatLoading) return
    setChatLoading(true)
    setChatResult(null)
    api.post('/analysis/heatmap-cell-chat', {
      project_id: projectId, run_id: runId,
      entity: drawerEntity, topic: drawerTopic,
      x_mode: xMode, question: chatQuestion,
      request_quotes: chatRequestQuotes,
      model: chatModel,
    }, { timeout: 120000 })
      .then(r => {
        setChatResult(r.data)
        setChatHistory(prev => [{ ...r.data, created_at: new Date().toISOString() }, ...prev])
        setChatQuestion('')
      })
      .catch(e => setChatResult({ error: e.response?.data?.detail || 'Failed' }))
      .finally(() => setChatLoading(false))
  }

  // Load all cached insights on mount/runId change
  useEffect(() => {
    if (!runId) return
    api.get('/analysis/heatmap-cell-insight', { params: { run_id: runId, source_level: sourceLevel } })
      .then(r => {
        const map = {}
        for (const it of (r.data?.insights || [])) map[it.key] = it
        setAllInsights(map)
      }).catch(() => {})
  }, [runId, sourceLevel])

  const openCellDrawer = useCallback((entity, topic) => {
    setDrawerEntity(entity)
    setDrawerTopic(topic)
    setDrawerTitle(`${entity} × ${topic}`)
    setDrawerOpen(true)
    setDrawerPage(1)
    setDrawerSentimentFilter('')
    setDrawerKeyword('')
    setCellInsight(null)
    setChatResult(null)
    setChatQuestion('')
    setSelectedThread(null)
    setThreadContent(null)

    // Fetch cached insight
    api.get('/analysis/heatmap-cell-insight', { params: { run_id: runId, entity, topic, source_level: sourceLevel } })
      .then(r => setCellInsight(r.data?.insight || null))
      .catch(() => {})
  }, [runId, sourceLevel])

  // Fetch posts when drawer filters change
  useEffect(() => {
    if (!drawerOpen || !drawerEntity) return
    setDrawerPostsLoading(true)
    const fp = { entity: drawerEntity }
    if (xMode === 'words') fp.word = drawerTopic
    else if (xMode === 'phrases') fp.phrase = drawerTopic
    else fp.topic_name = drawerTopic
    if (drawerSentimentFilter) fp.sentiment = drawerSentimentFilter
    if (drawerKeyword) fp.keyword = drawerKeyword
    fp.sort = drawerSort

    const gf = {}
    if (filters.dateRange?.length === 2) {
      gf.date_from = filters.dateRange[0].format('YYYY-MM-DD')
      gf.date_to = filters.dateRange[1].format('YYYY-MM-DD')
    }

    api.get('/analysis/posts-filtered', {
      params: { project_id: projectId, run_id: runId, page: drawerPage, page_size: drawerPageSize, ...fp, ...gf }
    }).then(r => setDrawerPosts(r.data || { total: 0, posts: [] }))
      .catch(() => setDrawerPosts({ total: 0, posts: [] }))
      .finally(() => setDrawerPostsLoading(false))
  }, [drawerOpen, drawerEntity, drawerTopic, drawerPage, drawerSort, drawerSentimentFilter, drawerKeyword])

  const generateInsight = (force = false) => {
    setInsightLoading(true)
    api.post('/analysis/heatmap-cell-insight', {
      run_id: runId, project_id: projectId, entity: drawerEntity, topic: drawerTopic,
      x_mode: xMode, model: insightModel, force,
    }, { timeout: 180000 })
      .then(r => {
        setCellInsight(r.data)
        // Update allInsights map
        if (r.data?.key) setAllInsights(prev => ({ ...prev, [r.data.key]: r.data }))
        message.success('Insight generated')
      })
      .catch(e => message.error(e.response?.data?.detail || 'Failed to generate insight'))
      .finally(() => setInsightLoading(false))
  }

  // Fetch data
  useEffect(() => {
    if (!runId) return
    const ents = entityFilterAll ? '' : selectedEntities.join(',')
    setLoading(true)
    api.get('/analysis/pipeline-heatmap', {
      params: {
        run_id: runId,
        x_mode: xMode,
        metric,
        entities: ents,
        source_level: sourceLevel,
        limit: 20,
      }
    }).then(r => {
      setData(r.data)
    }).catch(() => {}).finally(() => setLoading(false))
  }, [runId, xMode, metric, selectedEntities, entityFilterAll, sourceLevel])

  // Build heatmap chart data
  const heatData = []
  let maxVal = 0, minVal = 0
  data.y_axis.forEach((yVal, yi) => {
    const row = data.matrix[yi] || {}
    const crow = (data.count_matrix || [])[yi] || {}
    data.x_axis.forEach((xVal, xi) => {
      const val = row[xVal] || 0
      const n = crow[xVal] || 0
      heatData.push([xi, yi, val, n])
      if (val > maxVal) maxVal = val
      if (val < minVal) minVal = val
    })
  })

  const isScore = metric === 'avg_score' || metric === 'net_sentiment'
  const option = {
    tooltip: {
      position: 'top',
      formatter: p => {
        const xLabel = data.x_axis[p.value[0]]
        const yLabel = data.y_axis[p.value[1]]
        const val = p.value[2]
        const n = p.value[3] || 0
        return `<strong>${yLabel}</strong> × ${xLabel}<br/>${metric === 'count' ? `${val} mentions` : val} (n=${n})`
      },
    },
    grid: { left: 140, right: 60, top: 60, bottom: 80 },
    xAxis: {
      type: 'category', data: data.x_axis, splitArea: { show: true },
      axisLabel: { rotate: 45, fontSize: 11 },
    },
    yAxis: { type: 'category', data: data.y_axis, splitArea: { show: true } },
    visualMap: {
      min: isScore ? -1 : 0,
      max: isScore ? 1 : (maxVal || 1),
      calculable: true, orient: 'horizontal', left: 'center', top: 0,
      dimension: 2,
      inRange: isScore
        ? { color: ['#ff4d4f', '#fff5e0', '#52c41a'] }
        : { color: ['#fff5e0', '#d4a843', '#8b6914'] },
    },
    series: [{
      type: 'heatmap', data: heatData,
      label: {
        show: true,
        formatter: p => {
          const v = p.value[2]
          const n = p.value[3] || 0
          if (v === 0) return ''
          return `${v}\n(${n})`
        },
        fontSize: 10,
        lineHeight: 14,
      },
      emphasis: { itemStyle: { shadowBlur: 10, shadowColor: 'rgba(0,0,0,0.3)' } },
    }],
  }

  const handleCellClick = (p) => {
    const xLabel = data.x_axis[p.value[0]]
    const yLabel = data.y_axis[p.value[1]]
    openCellDrawer(yLabel, xLabel)
  }

  const toggleEntity = (ent) => {
    setEntityFilterAll(false)
    setSelectedEntities(prev =>
      prev.includes(ent) ? prev.filter(e => e !== ent) : [...prev, ent]
    )
  }

  const toggleAllEntities = () => {
    if (entityFilterAll) {
      setEntityFilterAll(false)
      setSelectedEntities([])
    } else {
      setEntityFilterAll(true)
      setSelectedEntities(entityOptions)
    }
  }

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Entity filter sidebar */}
      <div style={{ width: 200, flexShrink: 0 }}>
        <Card size="small" title="Entity Filter" bodyStyle={{ padding: '8px 12px' }}>
          <div style={{ marginBottom: 8 }}>
            <ExportHtmlButton page="heatmap" params={{ run_id: runId, project_id: projectId, x_mode: xMode || 'consolidated_tags', metric: metric || 'avg_score', source_level: sourceLevel || 'all', entities: (entityFilterAll ? '' : selectedEntities.join(',')) }} />
          </div>
          <Checkbox
            checked={entityFilterAll}
            onChange={toggleAllEntities}
            style={{ marginBottom: 8 }}
          >
            <Text strong style={{ fontSize: 12 }}>All Entities</Text>
          </Checkbox>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {entityOptions.map(ent => (
              <Checkbox
                key={ent}
                checked={entityFilterAll || selectedEntities.includes(ent)}
                disabled={entityFilterAll}
                onChange={() => toggleEntity(ent)}
              >
                <Text style={{ fontSize: 12 }}>{ent}</Text>
              </Checkbox>
            ))}
          </div>
          {!entityOptions.length && (
            <Text type="secondary" style={{ fontSize: 11 }}>No entities configured. Set target &amp; competitors in Config.</Text>
          )}
        </Card>
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Spin spinning={loading}>
          <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Heat Map</div>

          <Card
            title="Entity × Topic Heatmap"
            extra={
              <Space>
                <span style={{ fontSize: 12 }}>X-axis:</span>
                <Select value={xMode} onChange={setXMode} style={{ width: 170 }} size="small"
                  options={[
                    { value: 'consolidated_tags', label: 'Consolidated Tags', disabled: !hasConsolidated },
                    { value: 'topics', label: 'Topic Tags' },
                    { value: 'phrases', label: 'Key Phrases' },
                    { value: 'words', label: 'Keywords' },
                  ]} />
                <span style={{ fontSize: 12 }}>Metric:</span>
                <Select value={metric} onChange={setMetric} style={{ width: 150 }} size="small"
                  options={[
                    { value: 'avg_score', label: 'Avg Sentiment' },
                    { value: 'count', label: '# Mentions' },
                    { value: 'net_sentiment', label: 'Net Sentiment' },
                  ]} />
                <span style={{ fontSize: 12 }}>Level:</span>
                <Select value={sourceLevel} onChange={setSourceLevel} style={{ width: 110 }} size="small"
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'post', label: 'Posts' },
                    { value: 'comment', label: 'Comments' },
                  ]} />
                <Button icon={<DownloadOutlined />} size="small" type="text"
                  onClick={() => {
                    const headers = ['Entity \\ Topic', ...data.x_axis]
                    const rows = data.y_axis.map((y, yi) => {
                      const row = data.matrix[yi] || {}
                      return [y, ...data.x_axis.map(x => row[x] || 0)]
                    })
                    downloadCSV('heatmap.csv', headers, rows)
                  }} />
                <Select value={entityScope} onChange={setEntityScope} style={{ width: 130 }} size="small"
                  options={[
                    { value: 'all', label: 'All Entities' },
                    { value: 'target', label: 'Target Only' },
                  ]} />
                <Tooltip title={`Generate AI comments for ${entityScope === 'target' ? 'target entity' : 'all entities'} × topic cells (uses LLM)`}>
                  <Button icon={<RobotOutlined />} size="small" type={Object.keys(allInsights).length > 0 ? 'text' : 'primary'}
                    loading={batchGenerating}
                    onClick={() => {
                      setBatchGenerating(true)
                      setBatchResult(null)
                      api.post('/jobs/meta-analysis/heatmap-cells', {
                        project_id: projectId, run_id: runId, x_mode: xMode, model: insightModel, source_level: sourceLevel, entity_scope: entityScope,
                      }, { timeout: 600000 }).then(r => {
                        setBatchResult(r.data)
                        message.success(`Generated ${r.data.new} new cell insights (${r.data.cached} cached)`)
                        // Reload cached insights
                        api.get('/analysis/heatmap-cell-insight', { params: { run_id: runId, source_level: sourceLevel } })
                          .then(r2 => {
                            const map = {}
                            for (const it of (r2.data?.insights || [])) map[it.key] = it
                            setAllInsights(map)
                          })
                      }).catch(e => message.error('Batch generation failed: ' + (e.response?.data?.detail || e.message)))
                        .finally(() => setBatchGenerating(false))
                    }}
                  >
                    {Object.keys(allInsights).length > 0 ? '' : 'Generate AI'}
                  </Button>
                </Tooltip>
                {Object.keys(allInsights).length > 0 && (
                  <Tag color="blue" style={{ fontSize: 10 }}>{Object.keys(allInsights).length} AI comments</Tag>
                )}
              </Space>
            }
          >
            {!hasConsolidated && xMode === 'consolidated_tags' && (
              <Tag color="orange" style={{ marginBottom: 8, fontSize: 11 }}>
                No consolidated tags — run Tag Consolidation in Config → Meta-Analysis, or switch to Topic Tags
              </Tag>
            )}
            {data.x_axis.length > 0 && data.y_axis.length > 0 ? (
              <ReactECharts option={option} style={{ height: Math.max(300, data.y_axis.length * 60 + 120) }}
                onEvents={{ click: handleCellClick }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 60, color: '#999' }}>
                {runId ? 'No data for current selection' : 'Select an analysis run to populate the heatmap'}
              </div>
            )}
          </Card>
        </Spin>
      </div>

      {/* Enhanced cell drawer — left side */}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        placement="left"
        width={720}
        title={<span>{drawerTitle} <Tag>{drawerPosts.total} posts</Tag></span>}
        styles={{ body: { padding: '12px 16px', overflow: 'auto' } }}
      >
        {/* AI Insight section */}
        <Card size="small" style={{ marginBottom: 12, borderLeft: '3px solid #1677ff' }}
          title={<span><BulbOutlined style={{ color: '#faad14', marginRight: 6 }} />AI Insight</span>}
          extra={
            <Space size={4}>
              <Select size="small" value={insightModel} onChange={setInsightModel} style={{ width: 120 }}
                options={MODEL_OPTIONS.map(m => ({ value: m, label: m }))} />
              {cellInsight ? (
                <Tooltip title="Re-generate">
                  <Button size="small" icon={<ReloadOutlined />} loading={insightLoading}
                    onClick={() => generateInsight(true)} />
                </Tooltip>
              ) : (
                <Button size="small" type="primary" icon={<ThunderboltOutlined />}
                  loading={insightLoading} onClick={() => generateInsight(false)}>
                  Generate
                </Button>
              )}
            </Space>
          }
        >
          {insightLoading ? (
            <Spin size="small" />
          ) : cellInsight ? (
            <div style={{ fontSize: 13, lineHeight: '1.7' }}>
              {cellInsight.pattern && (
                <div style={{ marginBottom: 8, fontWeight: 500, color: '#333' }}>
                  {cellInsight.pattern}
                </div>
              )}
              <Space style={{ marginBottom: 8 }} wrap>
                <Tag color="green">{cellInsight.positive || 0} positive</Tag>
                <Tag color="red">{cellInsight.negative || 0} negative</Tag>
                <Tag>{cellInsight.neutral || 0} neutral</Tag>
                <Tag color="blue">{cellInsight.evidence_count || 0} excerpts</Tag>
                {cellInsight.model && <Tag style={{ fontSize: 10 }}>{cellInsight.model}</Tag>}
                {cellInsight.created_at && (
                  <Text type="secondary" style={{ fontSize: 10 }}>{cellInsight.created_at.slice(0, 10)}</Text>
                )}
              </Space>
              {cellInsight.positive_drivers && cellInsight.positive_drivers !== 'N/A' && (
                <div style={{ marginBottom: 6 }}>
                  <Text type="success" strong style={{ fontSize: 11 }}>Positive: </Text>
                  <Text style={{ fontSize: 12 }}>{cellInsight.positive_drivers}</Text>
                </div>
              )}
              {cellInsight.negative_drivers && cellInsight.negative_drivers !== 'N/A' && (
                <div style={{ marginBottom: 6 }}>
                  <Text type="danger" strong style={{ fontSize: 11 }}>Negative: </Text>
                  <Text style={{ fontSize: 12 }}>{cellInsight.negative_drivers}</Text>
                </div>
              )}
              {cellInsight.key_quotes?.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <Text type="secondary" strong style={{ fontSize: 11 }}>Key Quotes:</Text>
                  {cellInsight.key_quotes.map((q, i) => (
                    <div key={i} style={{ fontSize: 12, color: '#555', paddingLeft: 8, borderLeft: '2px solid #e8e8e8',
                      marginTop: 4, fontStyle: 'italic' }}>
                      {q}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              No AI insight yet. Click Generate, or run "Heatmap Cell Insights" in Config → Meta-Analysis.
            </Text>
          )}
        </Card>

        <Divider style={{ margin: '8px 0' }} />

        {/* Post filters */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
          <Input.Search size="small" placeholder="Search in posts..."
            allowClear style={{ width: 200 }}
            onSearch={v => { setDrawerKeyword(v); setDrawerPage(1) }}
            onClear={() => { setDrawerKeyword(''); setDrawerPage(1) }} />
          <Radio.Group size="small" value={drawerSentimentFilter}
            onChange={e => { setDrawerSentimentFilter(e.target.value); setDrawerPage(1) }}>
            <Radio.Button value="">All</Radio.Button>
            <Radio.Button value="positive">Positive</Radio.Button>
            <Radio.Button value="negative">Negative</Radio.Button>
            <Radio.Button value="neutral">Neutral</Radio.Button>
          </Radio.Group>
          <Select size="small" value={drawerSort} onChange={v => { setDrawerSort(v); setDrawerPage(1) }}
            style={{ width: 120 }}
            options={[
              { value: 'date', label: 'Newest first' },
              { value: 'score', label: 'Top score' },
              { value: 'sentiment', label: 'Most positive' },
              { value: '-sentiment', label: 'Most negative' },
            ]} />
        </div>

        {/* Posts table */}
        <Table
          dataSource={drawerPosts.posts} rowKey="id" size="small"
          loading={drawerPostsLoading}
          pagination={{
            current: drawerPage, pageSize: drawerPageSize, total: drawerPosts.total,
            showSizeChanger: false, onChange: p => setDrawerPage(p), size: 'small',
            showTotal: t => `${t} posts`,
          }}
          columns={[
            {
              title: 'Title', dataIndex: 'title', ellipsis: true,
              render: (t, r) => (
                <a onClick={() => setSelectedThread({ source_url: r.source_url, entity: drawerEntity, sentiment_label: r.sentiment_label, sentiment_score: r.sentiment_score })}
                  style={{ cursor: 'pointer', fontSize: 12 }}>
                  {t || r.snippet?.slice(0, 60) || '(no title)'}
                </a>
              ),
            },
            { title: 'Sub', dataIndex: 'subreddit', width: 100, render: v => v ? <Tag style={{ fontSize: 10 }}>r/{v}</Tag> : '—' },
            {
              title: 'Sent.', dataIndex: 'sentiment_label', width: 80,
              render: s => s ? <Tag color={SENTIMENT_COLORS[s]} style={{ fontSize: 10 }}>{s}</Tag> : '—',
            },
            { title: 'Score', dataIndex: 'score', width: 50, align: 'right' },
            { title: 'Date', dataIndex: 'date', width: 90, render: v => v?.split('T')[0] || '—' },
            {
              title: '', key: 'link', width: 30,
              render: (_, r) => r.source_url
                ? <a href={r.source_url} target="_blank" rel="noreferrer"><LinkOutlined /></a> : null,
            },
          ]}
          expandable={{
            expandedRowRender: r => (
              <Paragraph style={{ fontSize: 12, maxHeight: 200, overflow: 'auto', margin: 0 }}>
                {r.snippet || 'No content'}
              </Paragraph>
            ),
          }}
        />

        {/* AI Chat section */}
        <Collapse size="small" style={{ marginTop: 12 }}
          items={[{
            key: 'ai-chat',
            label: <span><SendOutlined style={{ marginRight: 6 }} />Ask AI about {drawerEntity} × {drawerTopic}</span>,
            extra: chatHistory.length > 0 ? (
              <Button size="small" type="text" icon={<HistoryOutlined />}
                onClick={e => { e.stopPropagation(); setChatHistoryOpen(true) }}>
                {chatHistory.length}
              </Button>
            ) : null,
            children: (
              <div>
                <div style={{ marginBottom: 8 }}>
                  <Checkbox checked={chatRequestQuotes} onChange={e => setChatRequestQuotes(e.target.checked)}>
                    <span style={{ fontSize: 11 }}>Verify quotes</span>
                  </Checkbox>
                </div>
                <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
                  <Input.TextArea
                    value={chatQuestion}
                    onChange={e => setChatQuestion(e.target.value)}
                    placeholder={`e.g. "What are common complaints about ${drawerEntity} for ${drawerTopic}?"`}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                    style={{ flex: 1, fontSize: 12 }}
                    onPressEnter={e => { if (!e.shiftKey) { e.preventDefault(); handleChatSubmit() } }}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <Select size="small" value={chatModel} onChange={setChatModel}
                      style={{ width: 120, fontSize: 11 }}
                      options={MODEL_OPTIONS.map(m => ({ value: m, label: m }))} />
                    <Button type="primary" size="small" icon={<SendOutlined />}
                      loading={chatLoading} onClick={handleChatSubmit}>Ask</Button>
                  </div>
                </div>
                {chatResult && (
                  <div style={{ padding: 10, background: '#fafafa', borderRadius: 6, fontSize: 12 }}>
                    {chatResult.error ? (
                      <Text type="danger">{chatResult.error}</Text>
                    ) : (
                      <>
                        {chatResult.excerpt_count != null && (
                          <Tag style={{ marginBottom: 8, fontSize: 10 }}>{chatResult.excerpt_count} excerpts analyzed</Tag>
                        )}
                        <VerifiedQuoteRenderer text={chatResult.answer} />
                      </>
                    )}
                  </div>
                )}
              </div>
            ),
          }]}
        />
      </Drawer>

      {/* Chat History Modal */}
      <Modal open={chatHistoryOpen} onCancel={() => setChatHistoryOpen(false)} footer={null}
        width={700} title={`Chat History — ${drawerEntity} × ${drawerTopic}`}>
        <List dataSource={chatHistory} renderItem={item => (
          <List.Item>
            <div style={{ width: '100%' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <Text strong style={{ fontSize: 12 }}>{item.question}</Text>
                <Text type="secondary" style={{ fontSize: 10 }}>{item.created_at?.slice(0, 16)}</Text>
              </div>
              <div style={{ maxHeight: 200, overflow: 'auto' }}>
                <VerifiedQuoteRenderer text={item.answer} />
              </div>
            </div>
          </List.Item>
        )} />
        {chatHistory.length === 0 && <Empty description="No history yet" />}
      </Modal>

      {/* Thread detail drawer — RIGHT side */}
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
              {/* Entity + sentiment info */}
              {selectedThread?.entity && (
                <div style={{ marginBottom: 12, padding: '8px 12px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
                  <Space size={8} wrap>
                    <Tag color="purple" style={{ fontSize: 11, fontWeight: 600 }}>{selectedThread.entity}</Tag>
                    {selectedThread.sentiment_label && (
                      <Tag color={SENTIMENT_COLORS[selectedThread.sentiment_label]} style={{ fontSize: 11 }}>
                        {selectedThread.sentiment_label}
                      </Tag>
                    )}
                    {selectedThread.sentiment_score != null && (
                      <Text style={{ fontSize: 11 }}>Score: {selectedThread.sentiment_score}</Text>
                    )}
                    <Tag style={{ fontSize: 10 }}>{drawerTopic}</Tag>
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
            <Empty description={threadContentLoading ? 'Loading...' : 'Click a thread title to view details'} />
          )}
        </Spin>
      </Drawer>
    </div>
  )
}
