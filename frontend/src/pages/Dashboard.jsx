import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import {
  Card, Select, Table, Tag, Space, Typography, Tabs, Input, Divider,
  Statistic, Row, Col, Badge, Collapse, Alert, Button, Modal, Empty,
  Tooltip, Progress, Drawer, Spin, message, Radio, Checkbox
} from 'antd'
import {
  SearchOutlined, BarChartOutlined, FilterOutlined, EyeOutlined,
  ThunderboltOutlined, ReloadOutlined, ExportOutlined, LineChartOutlined
} from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import { findPreferredDefaultRun, sortCompletedRuns } from '../utils/runs'

const { Text, Paragraph, Title } = Typography
const { Panel } = Collapse

const SENTIMENT_COLORS = { positive: 'green', negative: 'red', neutral: 'default', mixed: 'gold' }
const SOURCE_COLORS = { thread: 'geekblue', poster: 'purple', comment: 'default' }

const ANALYSIS_LABELS = {
  identification: 'Entity Identification',
  sentiment: 'Sentiment Analysis',
  entity_sentiment: 'Entity-Level Sentiment',
  pairwise_comparison: 'Pairwise Comparisons',
  dimension: 'Dimension Analysis',
  topic_tagging: 'Topic Tagging',
  custom: 'Custom',
}

// =====================================================
// Main Dashboard Page
// =====================================================
export default function Dashboard() {
  const ctx = useOutletContext() || {}
  const projectId = ctx.projectId
  const runId = ctx.runId
  const [runs, setRuns] = useState([])
  const [selectedRunId, setSelectedRunId] = useState(null)
  const [data, setData] = useState(null)       // {threads, meta, count}
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState('overview')

  // Fetch runs for this project
  useEffect(() => {
    if (!projectId) return
    api.get('/jobs/analysis-runs', { params: { project_id: projectId } })
      .then(r => {
        const list = sortCompletedRuns(r.data)
        setRuns(list)
        const contextRun = runId ? list.find(run => run.id === runId) : null
        const preferred = findPreferredDefaultRun(list)
        setSelectedRunId(contextRun?.id || preferred?.id || null)
      }).catch(() => setRuns([]))
  }, [projectId, runId])

  // Load pipeline results
  const loadResults = useCallback(() => {
    if (!selectedRunId) return
    setLoading(true)
    api.get(`/jobs/pipeline-results/${selectedRunId}`)
      .then(r => setData(r.data))
      .catch(() => message.error('Failed to load results'))
      .finally(() => setLoading(false))
  }, [selectedRunId])

  useEffect(() => { loadResults() }, [loadResults])

  if (!projectId) return <Empty description="Select a project" />

  const tabItems = [
    { key: 'overview', label: 'Overview', children: data ? <OverviewTab data={data} /> : null },
    { key: 'trends', label: 'Trends', children: data ? <TrendsTab data={data} /> : null },
    { key: 'sentiment', label: 'Sentiment', children: data ? <SentimentTab data={data} /> : null },
    { key: 'entities', label: 'Entities', children: data ? <EntitiesTab data={data} /> : null },
    { key: 'dimensions', label: 'Dimensions', children: data ? <DimensionsTab data={data} /> : null },
    { key: 'topics', label: 'Topics', children: data ? <TopicsTab data={data} /> : null },
    { key: 'comparisons', label: 'Comparisons', children: data ? <ComparisonsTab data={data} /> : null },
    { key: 'threads', label: 'Thread Explorer', children: data ? <ThreadExplorerTab data={data} /> : null },
    { key: 'meta', label: 'Meta-Analysis', children: data ? <MetaAnalysisTab data={data} projectId={projectId} runId={selectedRunId} /> : null },
  ]

  return (
    <div>
      <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Title level={4} style={{ margin: 0 }}>Pipeline Dashboard</Title>
        <Space>
          <Text type="secondary">Run:</Text>
          <Select style={{ width: 240 }} value={selectedRunId}
            onChange={setSelectedRunId}
            options={runs.map(r => ({ value: r.id, label: `${r.name} (run #${r.id})` }))}
            placeholder="Select run" />
          <Button icon={<ReloadOutlined />} onClick={loadResults} loading={loading}>Refresh</Button>
        </Space>
      </div>

      {loading && !data && <div style={{ textAlign: 'center', padding: 80 }}><Spin size="large" /></div>}
      {!loading && !data && <Empty description="No results. Select a completed run." />}
      {data && (
        <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} type="card" />
      )}
    </div>
  )
}

// =====================================================
// Helper: aggregate all results for one analysis type across threads
// =====================================================
function collectByType(data, type) {
  const items = []
  for (const thread of data.threads) {
    for (const a of thread.analyses) {
      if (a.analysis_type === type && !a.error && a.result) {
        items.push({ ...a, thread_title: thread.thread_title, thread_url: thread.thread_url, thread_key: thread.thread_key })
      }
    }
  }
  return items
}

// =====================================================
// Overview Tab: summary stats
// =====================================================
function OverviewTab({ data }) {
  const { meta } = data
  return (
    <div>
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={4}><Card size="small"><Statistic title="Threads" value={meta.total_threads} /></Card></Col>
        <Col span={4}><Card size="small"><Statistic title="Results" value={meta.total_ok} valueStyle={{ color: '#52c41a' }} suffix={meta.total_errors > 0 ? <Text type="danger"> +{meta.total_errors} err</Text> : null} /></Card></Col>
        <Col span={4}><Card size="small"><Statistic title="Avg Sentiment" value={meta.avg_sentiment_score} precision={3} valueStyle={{ color: meta.avg_sentiment_score >= 0 ? '#52c41a' : '#ff4d4f' }} /></Card></Col>
        <Col span={12}>
          <Card size="small" title="Sentiment Distribution">
            <Space wrap>{Object.entries(meta.sentiment_distribution || {}).map(([label, cnt]) => (
              <Tag key={label} color={SENTIMENT_COLORS[label]}>{label}: {cnt}</Tag>
            ))}</Space>
          </Card>
        </Col>
      </Row>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card size="small" title="Analysis Types">
            {Object.entries(meta.type_counts || {}).map(([type, counts]) => (
              <div key={type} style={{ marginBottom: 4 }}>
                <Tag color="blue">{ANALYSIS_LABELS[type] || type}</Tag>
                <Text>{counts.ok} ok</Text>
                {counts.error > 0 && <Text type="danger" style={{ marginLeft: 4 }}>{counts.error} err</Text>}
              </div>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card size="small" title="Top Entities">
            {(meta.top_entities || []).slice(0, 15).map(e => (
              <div key={e.name} style={{ marginBottom: 2 }}>
                <Tag>{e.name}</Tag>
                <Text type="secondary">({e.count})</Text>
                {e.avg_score !== 0 && <Text style={{ color: e.avg_score >= 0 ? '#52c41a' : '#ff4d4f', marginLeft: 4, fontSize: 11 }}>{e.avg_score > 0 ? '+' : ''}{e.avg_score}</Text>}
              </div>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card size="small" title="Top Topics">
            {(meta.top_topics || []).slice(0, 15).map(t => (
              <Tag key={t.tag} color="purple" style={{ marginBottom: 4 }}>{t.tag} ({t.count})</Tag>
            ))}
            {meta.dimension_summary?.length > 0 && (
              <>
                <Divider style={{ margin: '8px 0' }} />
                <Text type="secondary" style={{ fontSize: 11 }}>Dimensions (avg)</Text>
                <div>{meta.dimension_summary.map(d => (
                  <Tag key={d.name} color="cyan" style={{ marginBottom: 4 }}>{d.name}: {d.avg_score}/5 ({d.count})</Tag>
                ))}</div>
              </>
            )}
          </Card>
        </Col>
      </Row>
    </div>
  )
}

// =====================================================
// Trends Tab: entity mention timeseries with tag & granularity filters
// =====================================================
function TrendsTab({ data }) {
  const [timeBucket, setTimeBucket] = useState('week')   // week | month | day
  const [sourceLevel, setSourceLevel] = useState('all')  // all | thread | poster | comment
  const [selectedEntities, setSelectedEntities] = useState([])
  const [tagFilter, setTagFilter] = useState([])
  const [useParsedTags, setUseParsedTags] = useState(true) // meta (parsed) vs raw tags

  // --- Extract per-thread data ---
  const { threadData, allEntities, allTags } = useMemo(() => {
    const threadData = []  // [{date, entities: [{name, type, source_type}], tags: [str], rawTags: [str]}]
    const entitySet = new Set()
    const tagSet = new Set()
    const rawTagSet = new Set()

    for (const thread of data.threads) {
      const date = thread.created_date ? new Date(thread.created_date) : null
      if (!date || isNaN(date.getTime())) continue

      // Collect entities from identification results
      const entities = []
      for (const a of thread.analyses) {
        if (a.analysis_type === 'identification' && !a.error && a.result) {
          for (const it of (a.result.items || [])) {
            for (const e of (it.entities || [])) {
              entities.push({ name: e.name, type: e.type, source_type: it.source_type })
              entitySet.add(e.name)
            }
          }
        }
      }

      // Collect tags from topic_tagging
      const tags = []    // parsed/curated tags (from items)
      const rawTags = []
      for (const a of thread.analyses) {
        if (a.analysis_type === 'topic_tagging' && !a.error && a.result) {
          for (const it of (a.result.items || [])) {
            if (it.tag) { tags.push(it.tag); tagSet.add(it.tag) }
          }
        }
        // raw tags come from sentiment analysis tags
        if (a.analysis_type === 'sentiment' && !a.error && a.result) {
          for (const it of (a.result.items || [])) {
            for (const t of (it.tags || [])) { rawTags.push(t); rawTagSet.add(t) }
          }
        }
      }

      // If no identification results, still include thread with "All Threads" for tag-only trends
      threadData.push({ date, entities, tags, rawTags, thread })
    }

    return {
      threadData,
      allEntities: [...entitySet].sort(),
      allTags: { parsed: [...tagSet].sort(), raw: [...rawTagSet].sort() },
    }
  }, [data])

  // Default to all entities (first load)
  useEffect(() => {
    if (allEntities.length > 0 && selectedEntities.length === 0) {
      setSelectedEntities(allEntities.slice(0, 10)) // top 10 by default
    }
  }, [allEntities])

  // --- Build timeseries ---
  const { series, xLabels } = useMemo(() => {
    const activeTags = useParsedTags ? allTags.parsed : allTags.raw

    // Filter threads by tag
    const filtered = threadData.filter(td => {
      if (tagFilter.length === 0) return true
      const threadTags = useParsedTags ? td.tags : td.rawTags
      return tagFilter.some(t => threadTags.includes(t))
    })

    // Filter entities by source level
    const filterEntities = (entities) => {
      if (sourceLevel === 'all') return entities
      return entities.filter(e => e.source_type === sourceLevel)
    }

    // Group by time bucket
    const bucketKey = (d) => {
      if (timeBucket === 'day') return d.toISOString().slice(0, 10)
      if (timeBucket === 'month') return d.toISOString().slice(0, 7)
      // week: ISO week start (Monday)
      const day = d.getDay()
      const diff = d.getDate() - day + (day === 0 ? -6 : 1)
      const monday = new Date(d)
      monday.setDate(diff)
      return monday.toISOString().slice(0, 10)
    }

    // Count entity mentions per bucket
    const bucketMap = {}  // {bucketKey: {entityName: count}}
    for (const td of filtered) {
      const bk = bucketKey(td.date)
      if (!bucketMap[bk]) bucketMap[bk] = {}
      const ents = filterEntities(td.entities)
      for (const e of ents) {
        if (selectedEntities.length > 0 && !selectedEntities.includes(e.name)) continue
        bucketMap[bk][e.name] = (bucketMap[bk][e.name] || 0) + (e.type === 'other' ? 1 : 1)
      }
      // Also count threads with no entity matches as "Untagged" if no entities found
    }

    // Sort buckets chronologically
    const xLabels = Object.keys(bucketMap).sort()
    // Build echarts series — one per selected entity
    const entitiesToShow = selectedEntities.length > 0 ? selectedEntities : allEntities.slice(0, 10)
    const COLORS = ['#1890ff', '#52c41a', '#ff4d4f', '#faad14', '#722ed1', '#13c2c2', '#eb2f96', '#fa8c16', '#2f54eb', '#a0d911', '#f5222d', '#597ef7']
    const series = entitiesToShow.map((entity, idx) => ({
      name: entity,
      type: 'line',
      smooth: true,
      symbol: 'circle',
      symbolSize: 4,
      data: xLabels.map(bk => bucketMap[bk]?.[entity] || 0),
      itemStyle: { color: COLORS[idx % COLORS.length] },
    }))

    return { series, xLabels }
  }, [threadData, timeBucket, sourceLevel, selectedEntities, tagFilter, useParsedTags, allTags, allEntities])

  // --- Also compute "total mentions per bucket" for the overview line ---
  const chartOption = useMemo(() => ({
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross' },
    },
    legend: {
      type: 'scroll',
      bottom: 0,
      data: series.map(s => s.name),
    },
    grid: { left: 50, right: 16, top: 24, bottom: 60 },
    xAxis: {
      type: 'category',
      data: xLabels,
      axisLabel: { rotate: 30, fontSize: 11 },
    },
    yAxis: {
      type: 'value',
      name: 'Mentions',
      minInterval: 1,
    },
    series,
    dataZoom: xLabels.length > 20 ? [{ type: 'slider', bottom: 35 }] : [],
  }), [series, xLabels])

  const tagOptions = useParsedTags ? allTags.parsed : allTags.raw

  return (
    <div>
      {/* Controls row */}
      <Card size="small" style={{ marginBottom: 12 }}>
        <Space wrap size={12} style={{ width: '100%' }}>
          <span>
            <Text type="secondary" style={{ fontSize: 11, marginRight: 4 }}>Time bucket:</Text>
            <Radio.Group size="small" value={timeBucket} onChange={e => setTimeBucket(e.target.value)}>
              <Radio.Button value="day">Day</Radio.Button>
              <Radio.Button value="week">Week</Radio.Button>
              <Radio.Button value="month">Month</Radio.Button>
            </Radio.Group>
          </span>
          <span>
            <Text type="secondary" style={{ fontSize: 11, marginRight: 4 }}>Source level:</Text>
            <Radio.Group size="small" value={sourceLevel} onChange={e => setSourceLevel(e.target.value)}>
              <Radio.Button value="all">All</Radio.Button>
              <Radio.Button value="thread">Thread</Radio.Button>
              <Radio.Button value="poster">Poster (OP)</Radio.Button>
              <Radio.Button value="comment">Comments</Radio.Button>
            </Radio.Group>
          </span>
          <span>
            <Checkbox checked={useParsedTags} onChange={e => { setUseParsedTags(e.target.checked); setTagFilter([]) }}>
              <Text style={{ fontSize: 12 }}>Use parsed tags</Text>
            </Checkbox>
          </span>
        </Space>
      </Card>

      <Row gutter={12}>
        {/* Left panel: entity + tag filters */}
        <Col span={5}>
          <Card size="small" title="Entities" style={{ marginBottom: 12 }}
            extra={<Space size={4}>
              <Button size="small" type="link" onClick={() => setSelectedEntities(allEntities)}>All</Button>
              <Button size="small" type="link" onClick={() => setSelectedEntities([])}>None</Button>
            </Space>}>
            <div style={{ maxHeight: 360, overflow: 'auto' }}>
              <Checkbox.Group value={selectedEntities} onChange={setSelectedEntities}
                style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {allEntities.map(e => (
                  <Checkbox key={e} value={e} style={{ fontSize: 12, marginLeft: 0 }}>{e}</Checkbox>
                ))}
              </Checkbox.Group>
              {allEntities.length === 0 && <Text type="secondary" style={{ fontSize: 12 }}>No entities found. Run an Entity Identification analysis.</Text>}
            </div>
          </Card>
          <Card size="small" title={useParsedTags ? 'Topic Tags (parsed)' : 'Sentiment Tags (raw)'}
            extra={tagFilter.length > 0 && <Button size="small" type="link" onClick={() => setTagFilter([])}>Clear</Button>}>
            <div style={{ maxHeight: 300, overflow: 'auto' }}>
              <Checkbox.Group value={tagFilter} onChange={setTagFilter}
                style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                {tagOptions.map(t => (
                  <Checkbox key={t} value={t} style={{ fontSize: 12, marginLeft: 0 }}>{t}</Checkbox>
                ))}
              </Checkbox.Group>
              {tagOptions.length === 0 && <Text type="secondary" style={{ fontSize: 12 }}>No tags available.</Text>}
            </div>
          </Card>
        </Col>

        {/* Main chart area */}
        <Col span={19}>
          <Card size="small" title={<Space><LineChartOutlined /> Entity Mention Trends</Space>}>
            {xLabels.length === 0 ? (
              <Empty description="No data for the selected filters. Check that threads have dates and entity identification results." />
            ) : (
              <ReactECharts option={chartOption} style={{ height: 450 }} notMerge />
            )}
            <div style={{ marginTop: 8, textAlign: 'right' }}>
              <Text type="secondary" style={{ fontSize: 11 }}>
                {threadData.length} threads with dates · {allEntities.length} entities · {xLabels.length} time buckets
              </Text>
            </div>
          </Card>
        </Col>
      </Row>
    </div>
  )
}

// =====================================================
// Sentiment Tab: tallies, distribution, drill-down
// =====================================================
function SentimentTab({ data }) {
  const [filterLabel, setFilterLabel] = useState(null)
  const [filterSource, setFilterSource] = useState(null)
  const [search, setSearch] = useState('')
  const [drawerThread, setDrawerThread] = useState(null)

  const all = collectByType(data, 'sentiment')
  // Flatten to individual items
  const flatItems = []
  for (const a of all) {
    const items = a.result?.items || []
    for (const it of items) {
      flatItems.push({ ...it, thread_title: a.thread_title, thread_url: a.thread_url, thread_key: a.thread_key })
    }
  }

  // Tallies
  const labelCounts = {}
  const sourceCounts = {}
  const tagCounts = {}
  for (const it of flatItems) {
    labelCounts[it.label] = (labelCounts[it.label] || 0) + 1
    sourceCounts[it.source_type] = (sourceCounts[it.source_type] || 0) + 1
    for (const t of (it.tags || [])) { tagCounts[t] = (tagCounts[t] || 0) + 1 }
  }

  const filtered = flatItems.filter(it => {
    if (filterLabel && it.label !== filterLabel) return false
    if (filterSource && it.source_type !== filterSource) return false
    if (search) {
      const q = search.toLowerCase()
      if (!(it.summary || '').toLowerCase().includes(q) &&
          !(it.thread_title || '').toLowerCase().includes(q) &&
          !(it.author || '').toLowerCase().includes(q)) return false
    }
    return true
  })

  return (
    <div>
      {/* Tallies */}
      <Row gutter={12} style={{ marginBottom: 12 }}>
        <Col span={8}>
          <Card size="small" title="By Label">
            {Object.entries(labelCounts).map(([l, c]) => (
              <Tag key={l} color={SENTIMENT_COLORS[l]} style={{ cursor: 'pointer', marginBottom: 4 }}
                onClick={() => setFilterLabel(filterLabel === l ? null : l)}>
                {l}: {c} {filterLabel === l && '✓'}
              </Tag>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card size="small" title="By Source Type">
            {Object.entries(sourceCounts).map(([s, c]) => (
              <Tag key={s} color={SOURCE_COLORS[s]} style={{ cursor: 'pointer', marginBottom: 4 }}
                onClick={() => setFilterSource(filterSource === s ? null : s)}>
                {s}: {c} {filterSource === s && '✓'}
              </Tag>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card size="small" title="Top Tags">
            <Space wrap>{Object.entries(tagCounts).sort((a, b) => b[1] - a[1]).slice(0, 20).map(([t, c]) => (
              <Tag key={t} color="orange">{t} ({c})</Tag>
            ))}</Space>
          </Card>
        </Col>
      </Row>

      <Space style={{ marginBottom: 8 }}>
        <Input size="small" prefix={<SearchOutlined />} placeholder="Search..." style={{ width: 260 }}
          value={search} onChange={e => setSearch(e.target.value)} allowClear />
        <Text type="secondary">{filtered.length} / {flatItems.length}</Text>
        {(filterLabel || filterSource) && (
          <Button size="small" onClick={() => { setFilterLabel(null); setFilterSource(null) }}>Clear filters</Button>
        )}
      </Space>

      <Table dataSource={filtered} rowKey={(_, i) => i} size="small"
        pagination={{ pageSize: 25, showSizeChanger: true, pageSizeOptions: [25, 50, 100] }}
        columns={[
          { title: 'Thread', dataIndex: 'thread_title', ellipsis: true, width: 250,
            render: (v, r) => <a href={r.thread_url} target="_blank" rel="noopener noreferrer">{v || r.thread_key}</a> },
          { title: 'Source', dataIndex: 'source_type', width: 90, render: v => <Tag color={SOURCE_COLORS[v]}>{v}</Tag>,
            filters: [{ text: 'thread', value: 'thread' }, { text: 'poster', value: 'poster' }, { text: 'comment', value: 'comment' }],
            onFilter: (v, r) => r.source_type === v },
          { title: 'Label', dataIndex: 'label', width: 100, render: v => <Tag color={SENTIMENT_COLORS[v]}>{v}</Tag>,
            filters: ['positive', 'negative', 'neutral', 'mixed'].map(l => ({ text: l, value: l })),
            onFilter: (v, r) => r.label === v },
          { title: 'Score', dataIndex: 'score', width: 70, sorter: (a, b) => (a.score || 0) - (b.score || 0) },
          { title: 'Author', dataIndex: 'author', width: 120, ellipsis: true },
          { title: 'Comment', dataIndex: 'comment_id', width: 90, render: v => v ? <Text code style={{ fontSize: 10 }}>{v}</Text> : null },
          { title: 'Tags', width: 180, render: (_, r) => (r.tags || []).map(t => <Tag key={t} color="orange" style={{ fontSize: 10 }}>{t}</Tag>) },
          { title: 'Summary', dataIndex: 'summary', ellipsis: true },
          { title: '', width: 40, render: (_, r) => (
            <Button size="small" type="link" icon={<EyeOutlined />}
              onClick={() => setDrawerThread(data.threads.find(t => t.thread_key === r.thread_key))} />
          )},
        ]}
      />

      <ThreadDrawer thread={drawerThread} onClose={() => setDrawerThread(null)} />
    </div>
  )
}

// =====================================================
// Entities Tab
// =====================================================
function EntitiesTab({ data }) {
  const [search, setSearch] = useState('')
  const [drawerThread, setDrawerThread] = useState(null)

  const all = collectByType(data, 'identification')
  // Aggregate entities across all threads
  const entityMap = {}
  for (const a of all) {
    const items = a.result?.items || []
    for (const it of items) {
      if (it.source_type !== 'thread') continue // aggregate from thread-level items
      for (const e of (it.entities || [])) {
        const key = e.name
        if (!entityMap[key]) entityMap[key] = { name: e.name, type: e.type, total_mentions: 0, thread_count: 0, _threads: new Set() }
        entityMap[key].total_mentions += (e.mentions || 1)
        if (!entityMap[key]._threads.has(a.thread_key)) {
          entityMap[key].thread_count++
          entityMap[key]._threads.add(a.thread_key)
        }
      }
    }
  }
  const entities = Object.values(entityMap).map(e => { delete e._threads; return e })
  entities.sort((a, b) => b.total_mentions - a.total_mentions)

  // Also aggregate entity sentiment from entity_sentiment type
  const esSentMap = {}
  for (const a of collectByType(data, 'entity_sentiment')) {
    for (const it of (a.result?.items || [])) {
      if (it.source_type !== 'thread') continue
      const name = it.entity
      if (!esSentMap[name]) esSentMap[name] = { positive: 0, negative: 0, neutral: 0, mixed: 0, total: 0, score_sum: 0 }
      esSentMap[name][it.sentiment] = (esSentMap[name][it.sentiment] || 0) + 1
      esSentMap[name].total++
      esSentMap[name].score_sum += (it.score || 0)
    }
  }

  const tableData = entities.map(e => ({
    ...e,
    sentiment: esSentMap[e.name] || null,
    avg_score: esSentMap[e.name] ? (esSentMap[e.name].score_sum / esSentMap[e.name].total).toFixed(2) : null,
  }))

  const filteredData = search
    ? tableData.filter(e => e.name.toLowerCase().includes(search.toLowerCase()))
    : tableData

  return (
    <div>
      <Space style={{ marginBottom: 12 }}>
        <Input size="small" prefix={<SearchOutlined />} placeholder="Filter entities..." style={{ width: 260 }}
          value={search} onChange={e => setSearch(e.target.value)} allowClear />
        <Text type="secondary">{filteredData.length} entities</Text>
      </Space>

      <Table dataSource={filteredData} rowKey="name" size="small"
        pagination={{ pageSize: 25, showSizeChanger: true }}
        columns={[
          { title: 'Entity', dataIndex: 'name', width: 160, sorter: (a, b) => a.name.localeCompare(b.name) },
          { title: 'Type', dataIndex: 'type', width: 100, render: v => <Tag>{v}</Tag>,
            filters: [...new Set(entities.map(e => e.type))].map(t => ({ text: t, value: t })),
            onFilter: (v, r) => r.type === v },
          { title: 'Mentions', dataIndex: 'total_mentions', width: 100, sorter: (a, b) => a.total_mentions - b.total_mentions, defaultSortOrder: 'descend' },
          { title: 'Threads', dataIndex: 'thread_count', width: 90, sorter: (a, b) => a.thread_count - b.thread_count },
          { title: 'Avg Score', dataIndex: 'avg_score', width: 90,
            render: v => v != null ? <Text style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f' }}>{v}</Text> : '-',
            sorter: (a, b) => (a.avg_score || 0) - (b.avg_score || 0) },
          { title: 'Sentiment', width: 200, render: (_, r) => r.sentiment ? (
            <Space size={2}>{['positive', 'negative', 'neutral', 'mixed'].filter(s => r.sentiment[s] > 0).map(s => (
              <Tag key={s} color={SENTIMENT_COLORS[s]}>{s}: {r.sentiment[s]}</Tag>
            ))}</Space>
          ) : '-' },
        ]}
      />

      <ThreadDrawer thread={drawerThread} onClose={() => setDrawerThread(null)} />
    </div>
  )
}

// =====================================================
// Dimensions Tab
// =====================================================
function DimensionsTab({ data }) {
  const all = collectByType(data, 'dimension')
  // Aggregate dimension scores across all threads
  const dimMap = {}
  for (const a of all) {
    for (const dim of (a.result?.dimensions || [])) {
      const name = dim.name
      if (!dimMap[name]) dimMap[name] = { name, scores: [], entity_scores: {}, threads: 0 }
      if (dim.score != null) dimMap[name].scores.push(dim.score)
      dimMap[name].threads++
      for (const [ent, sc] of Object.entries(dim.entity_scores || {})) {
        if (sc == null) continue
        if (!dimMap[name].entity_scores[ent]) dimMap[name].entity_scores[ent] = []
        dimMap[name].entity_scores[ent].push(sc)
      }
    }
  }

  const dims = Object.values(dimMap).map(d => ({
    name: d.name,
    avg_score: d.scores.length ? (d.scores.reduce((a, b) => a + b, 0) / d.scores.length).toFixed(2) : null,
    threads: d.threads,
    entity_avgs: Object.fromEntries(
      Object.entries(d.entity_scores).map(([ent, scores]) => [ent, (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2)])
    ),
  }))
  dims.sort((a, b) => (b.avg_score || 0) - (a.avg_score || 0))

  // Collect all entity names from entity_avgs for columns
  const allEntities = [...new Set(dims.flatMap(d => Object.keys(d.entity_avgs)))]

  return (
    <Table dataSource={dims} rowKey="name" size="small"
      pagination={{ pageSize: 25 }}
      columns={[
        { title: 'Dimension', dataIndex: 'name', width: 180, sorter: (a, b) => a.name.localeCompare(b.name) },
        { title: 'Avg Score', dataIndex: 'avg_score', width: 100,
          render: v => v != null ? <Text strong>{v}/5</Text> : '-',
          sorter: (a, b) => (a.avg_score || 0) - (b.avg_score || 0), defaultSortOrder: 'descend' },
        { title: 'Threads', dataIndex: 'threads', width: 80, sorter: (a, b) => a.threads - b.threads },
        ...allEntities.map(ent => ({
          title: ent, width: 100, dataIndex: ['entity_avgs', ent],
          render: v => v != null ? <Tag>{v}</Tag> : '-',
          sorter: (a, b) => (a.entity_avgs[ent] || 0) - (b.entity_avgs[ent] || 0),
        })),
      ]}
    />
  )
}

// =====================================================
// Topics Tab
// =====================================================
function TopicsTab({ data }) {
  const all = collectByType(data, 'topic_tagging')
  const tagMap = {}
  const entityTagMap = {}
  for (const a of all) {
    for (const it of (a.result?.items || [])) {
      const tag = it.tag
      if (!tag) continue
      if (!tagMap[tag]) tagMap[tag] = { tag, count: 0, thread_count: 0, _threads: new Set(), entities: {} }
      tagMap[tag].count++
      if (!tagMap[tag]._threads.has(a.thread_key)) {
        tagMap[tag].thread_count++
        tagMap[tag]._threads.add(a.thread_key)
      }
      if (it.entity) {
        tagMap[tag].entities[it.entity] = (tagMap[tag].entities[it.entity] || 0) + 1
        const ek = `${it.entity}|${tag}`
        entityTagMap[ek] = (entityTagMap[ek] || 0) + 1
      }
    }
    // flagged comments
    for (const fc of (a.result?.flagged_comments || [])) {
      for (const t of (fc.topics || [])) {
        if (!tagMap[t]) tagMap[t] = { tag: t, count: 0, thread_count: 0, _threads: new Set(), entities: {} }
        tagMap[t].count++
      }
    }
  }
  const topics = Object.values(tagMap).map(t => { delete t._threads; return t })
  topics.sort((a, b) => b.count - a.count)

  return (
    <Table dataSource={topics} rowKey="tag" size="small" pagination={{ pageSize: 30 }}
      columns={[
        { title: 'Topic', dataIndex: 'tag', width: 200, sorter: (a, b) => a.tag.localeCompare(b.tag) },
        { title: 'Mentions', dataIndex: 'count', width: 100, sorter: (a, b) => a.count - b.count, defaultSortOrder: 'descend' },
        { title: 'Threads', dataIndex: 'thread_count', width: 90, sorter: (a, b) => a.thread_count - b.thread_count },
        { title: 'Entities', width: 300, render: (_, r) => (
          <Space size={2} wrap>
            {Object.entries(r.entities || {}).sort((a, b) => b[1] - a[1]).map(([ent, cnt]) => (
              <Tag key={ent} color="blue">{ent} ({cnt})</Tag>
            ))}
          </Space>
        )},
      ]}
    />
  )
}

// =====================================================
// Comparisons Tab
// =====================================================
function ComparisonsTab({ data }) {
  const all = collectByType(data, 'pairwise_comparison')
  // Build pairwise tally: entity_a vs entity_b — wins, losses, ties per topic
  const pairMap = {}
  for (const a of all) {
    for (const c of (a.result?.comparisons || [])) {
      if (c.source_type && c.source_type !== 'thread') continue // thread-level only for aggregation
      const key = [c.entity_a, c.entity_b].sort().join(' vs ')
      if (!pairMap[key]) pairMap[key] = { pair: key, entity_a: c.entity_a, entity_b: c.entity_b, a_wins: 0, b_wins: 0, ties: 0, total: 0, topics: {} }
      const entry = pairMap[key]
      entry.total++
      // Support both new topics[] and old dimension string
      const topicList = c.topics?.length > 0 ? c.topics : [c.dimension || 'overall']
      for (const topic of topicList) {
        if (!entry.topics[topic]) entry.topics[topic] = { a_wins: 0, b_wins: 0, ties: 0 }
        if (c.winner === c.entity_a || c.winner === entry.entity_a) {
          entry.topics[topic].a_wins++
        } else if (c.winner === c.entity_b || c.winner === entry.entity_b) {
          entry.topics[topic].b_wins++
        } else {
          entry.topics[topic].ties++
        }
      }
      if (c.winner === c.entity_a || c.winner === entry.entity_a) {
        entry.a_wins++
      } else if (c.winner === c.entity_b || c.winner === entry.entity_b) {
        entry.b_wins++
      } else {
        entry.ties++
      }
    }
  }
  const pairs = Object.values(pairMap)
  pairs.sort((a, b) => b.total - a.total)

  return (
    <div>
      <Table dataSource={pairs} rowKey="pair" size="small" pagination={{ pageSize: 20 }}
        expandable={{
          expandedRowRender: record => (
            <Table dataSource={Object.entries(record.topics).map(([topic, d]) => ({ topic, ...d }))}
              rowKey="topic" size="small" pagination={false}
              columns={[
                { title: 'Topic', dataIndex: 'topic' },
                { title: `${record.entity_a} wins`, dataIndex: 'a_wins', render: v => <Text strong style={{ color: '#52c41a' }}>{v}</Text> },
                { title: `${record.entity_b} wins`, dataIndex: 'b_wins', render: v => <Text strong style={{ color: '#ff4d4f' }}>{v}</Text> },
                { title: 'Ties', dataIndex: 'ties' },
              ]}
            />
          ),
        }}
        columns={[
          { title: 'Pair', dataIndex: 'pair', width: 250 },
          { title: `A wins`, dataIndex: 'a_wins', width: 90, render: (v, r) => <Tooltip title={r.entity_a}><Text strong style={{ color: '#52c41a' }}>{v}</Text></Tooltip> },
          { title: `B wins`, dataIndex: 'b_wins', width: 90, render: (v, r) => <Tooltip title={r.entity_b}><Text strong style={{ color: '#ff4d4f' }}>{v}</Text></Tooltip> },
          { title: 'Ties', dataIndex: 'ties', width: 60 },
          { title: 'Total', dataIndex: 'total', width: 70, sorter: (a, b) => a.total - b.total, defaultSortOrder: 'descend' },
          { title: 'Topics', width: 300, render: (_, r) => (
            <Space wrap size={2}>
              {Object.keys(r.topics).map(d => <Tag key={d}>{d}</Tag>)}
            </Space>
          )},
        ]}
      />
    </div>
  )
}

// =====================================================
// Thread Explorer: full drill-down to any thread and comment
// =====================================================
function ThreadExplorerTab({ data }) {
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState(null)
  const [drawerThread, setDrawerThread] = useState(null)

  const filtered = data.threads.filter(t => {
    if (search) {
      const q = search.toLowerCase()
      if (!(t.thread_title || '').toLowerCase().includes(q) && !(t.thread_url || '').toLowerCase().includes(q)) return false
    }
    if (typeFilter) {
      if (!t.analyses.some(a => a.analysis_type === typeFilter)) return false
    }
    return true
  })

  return (
    <div>
      <Space style={{ marginBottom: 12 }} wrap>
        <Input size="small" prefix={<SearchOutlined />} placeholder="Search threads..."
          style={{ width: 300 }} value={search} onChange={e => setSearch(e.target.value)} allowClear />
        <Select size="small" style={{ width: 180 }} placeholder="Filter type" allowClear
          value={typeFilter} onChange={setTypeFilter}
          options={Object.entries(ANALYSIS_LABELS).map(([v, l]) => ({ value: v, label: l }))} />
        <Text type="secondary">{filtered.length} / {data.threads.length}</Text>
      </Space>

      <Table dataSource={filtered} rowKey="thread_key" size="small"
        pagination={{ pageSize: 25, showSizeChanger: true, pageSizeOptions: [25, 50, 100] }}
        columns={[
          { title: 'Thread', dataIndex: 'thread_title', ellipsis: true,
            render: (v, r) => <a href={r.thread_url} target="_blank" rel="noopener noreferrer">{v || r.thread_url || r.thread_key}</a> },
          { title: 'Analyses', dataIndex: 'analysis_count', width: 80, align: 'center' },
          { title: 'Types', width: 300, render: (_, r) => (
            <Space size={2} wrap>{[...new Set(r.analyses.map(a => a.analysis_type))].map(t => (
              <Tag key={t} color="blue" style={{ fontSize: 11 }}>{ANALYSIS_LABELS[t] || t}</Tag>
            ))}</Space>
          )},
          { title: 'Status', dataIndex: 'error_count', width: 80, align: 'center',
            render: (v, r) => v > 0 ? <Text type="danger">{v}/{r.analysis_count} err</Text> : <Tag color="green">OK</Tag> },
          { title: '', width: 40, render: (_, r) => (
            <Button size="small" type="link" icon={<EyeOutlined />} onClick={() => setDrawerThread(r)} />
          )},
        ]}
      />

      <ThreadDrawer thread={drawerThread} onClose={() => setDrawerThread(null)} />
    </div>
  )
}

// =====================================================
// Thread Detail Drawer: drill-down to individual posts and comments
// =====================================================
function ThreadDrawer({ thread, onClose }) {
  if (!thread) return null
  return (
    <Drawer title={thread.thread_title || thread.thread_url} open={!!thread}
      onClose={onClose} width={720} destroyOnClose>
      <div style={{ marginBottom: 12 }}>
        <a href={thread.thread_url} target="_blank" rel="noopener noreferrer">{thread.thread_url}</a>
      </div>
      {thread.analyses.map(a => (
        <Card key={a.id} size="small" style={{ marginBottom: 12 }}
          title={<Space><Tag color="blue">{ANALYSIS_LABELS[a.analysis_type] || a.analysis_type}</Tag>
            <Text type="secondary" style={{ fontSize: 11 }}>Model: {a.model_used}</Text>
            {a.error ? <Tag color="red">Error</Tag> : <Tag color="green">OK</Tag>}
          </Space>}>
          {a.error ? <Alert type="error" message={a.error} /> : (
            <pre style={{ fontSize: 11, maxHeight: 400, overflow: 'auto', background: '#fafafa', padding: 8, borderRadius: 4, margin: 0, whiteSpace: 'pre-wrap' }}>
              {JSON.stringify(a.result, null, 2)}
            </pre>
          )}
        </Card>
      ))}
    </Drawer>
  )
}

// =====================================================
// Meta-Analysis Tab
// =====================================================
function MetaAnalysisTab({ data, projectId, runId }) {
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaryResult, setSummaryResult] = useState(null)
  const [compContextLoading, setCompContextLoading] = useState(false)
  const [compContextResult, setCompContextResult] = useState(null)
  const [tagCleanupLoading, setTagCleanupLoading] = useState(false)
  const [tagCleanupResult, setTagCleanupResult] = useState(null)

  // Summarize findings across threads
  const runSummarize = async () => {
    setSummaryLoading(true)
    try {
      const r = await api.post(`/jobs/meta-analysis/summarize`, { project_id: projectId, run_id: runId })
      setSummaryResult(r.data)
      message.success('Summary generated')
    } catch (e) {
      message.error('Summary failed')
    } finally { setSummaryLoading(false) }
  }

  // Generate pairwise comparison context
  const runCompContext = async () => {
    setCompContextLoading(true)
    try {
      const r = await api.post(`/jobs/meta-analysis/comparison-context`, { project_id: projectId, run_id: runId })
      setCompContextResult(r.data)
      message.success('Comparison context generated')
    } catch (e) {
      message.error('Comparison context failed')
    } finally { setCompContextLoading(false) }
  }

  // Tag cleanup / consolidation
  const runTagCleanup = async () => {
    setTagCleanupLoading(true)
    try {
      const r = await api.post(`/jobs/meta-analysis/tag-cleanup`, { project_id: projectId, run_id: runId })
      setTagCleanupResult(r.data)
      message.success('Tag cleanup complete')
    } catch (e) {
      message.error('Tag cleanup failed')
    } finally { setTagCleanupLoading(false) }
  }

  return (
    <div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        message="Meta-analysis runs LLM-powered summarization across all pipeline results. Results are saved as v2 versions — originals are never overwritten." />

      <Row gutter={16}>
        <Col span={8}>
          <Card size="small" title="Cross-Thread Summarization"
            extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={summaryLoading} onClick={runSummarize}>Generate</Button>}>
            <Paragraph type="secondary" style={{ fontSize: 12 }}>
              Summarize sentiment, entity, dimension, and topic findings across all threads in this run.
            </Paragraph>
            {summaryResult && (
              <div style={{ marginTop: 8 }}>
                {Object.entries(summaryResult.summaries || {}).map(([key, text]) => (
                  <div key={key} style={{ marginBottom: 8 }}>
                    <Text strong>{key}</Text>
                    <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{text}</Paragraph>
                  </div>
                ))}
                {summaryResult.saved_as && <Tag color="green">Saved as: {summaryResult.saved_as}</Tag>}
              </div>
            )}
          </Card>
        </Col>

        <Col span={8}>
          <Card size="small" title="Comparison Context"
            extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={compContextLoading} onClick={runCompContext}>Generate</Button>}>
            <Paragraph type="secondary" style={{ fontSize: 12 }}>
              For each pairwise comparison where one entity wins, summarize why across threads (e.g., "Wells Fargo &gt; BofA because...").
            </Paragraph>
            {compContextResult && (
              <div style={{ marginTop: 8 }}>
                {(compContextResult.comparisons || []).map((c, i) => (
                  <Card key={i} size="small" style={{ marginBottom: 8, background: '#fafafa' }}>
                    <Text strong>{c.entity_a} vs {c.entity_b}</Text>
                    {(c.topics || (c.dimension ? [c.dimension] : [])).map(t => <Tag key={t} style={{ marginLeft: 4 }}>{t}</Tag>)}
                    <div style={{ marginTop: 4 }}>
                      <Text type="secondary">Winner: </Text><Text strong>{c.winner}</Text>
                    </div>
                    <Paragraph style={{ fontSize: 12, margin: '4px 0' }}>{c.context}</Paragraph>
                  </Card>
                ))}
                {compContextResult.saved_as && <Tag color="green">Saved as: {compContextResult.saved_as}</Tag>}
              </div>
            )}
          </Card>
        </Col>

        <Col span={8}>
          <Card size="small" title="Tag Cleanup & Consolidation"
            extra={<Button type="primary" size="small" icon={<ThunderboltOutlined />}
              loading={tagCleanupLoading} onClick={runTagCleanup}>Generate</Button>}>
            <Paragraph type="secondary" style={{ fontSize: 12 }}>
              Use LLM to merge near-duplicate sentiment/topic tags, standardize naming, and produce v2 tag sets. Originals are preserved.
            </Paragraph>
            {tagCleanupResult && (
              <div style={{ marginTop: 8 }}>
                {(tagCleanupResult.mappings || []).map((m, i) => (
                  <div key={i} style={{ marginBottom: 4 }}>
                    <Tag color="red">{m.original}</Tag> → <Tag color="green">{m.cleaned}</Tag>
                    {m.action && <Text type="secondary" style={{ fontSize: 10, marginLeft: 4 }}>({m.action})</Text>}
                  </div>
                ))}
                <Divider style={{ margin: '8px 0' }} />
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {tagCleanupResult.mappings?.length || 0} tags processed,
                  {' '}{tagCleanupResult.merged_count || 0} merged,
                  {' '}{tagCleanupResult.renamed_count || 0} renamed
                </Text>
                {tagCleanupResult.saved_as && <div><Tag color="green">Saved as: {tagCleanupResult.saved_as}</Tag></div>}
              </div>
            )}
          </Card>
        </Col>
      </Row>
    </div>
  )
}
