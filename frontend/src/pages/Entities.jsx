import { useEffect, useState, useMemo, useCallback } from 'react'
import { Card, Spin, Table, Tag, Button, Select, Input, Radio, Space, Checkbox, Typography, Divider, Collapse, message } from 'antd'
import { DownloadOutlined, ThunderboltOutlined, SearchOutlined, ClearOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text, Paragraph } = Typography

const SENT_COLORS = { positive: '#52c41a', negative: '#ff4d4f', neutral: '#8c8c8c', mixed: '#faad14' }

export default function Entities() {
  const { filters, projectId, runId, runs, project } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState({ entities: [], subreddits: [], topics: [] })

  // Slice filters
  const [sourceLevel, setSourceLevel] = useState('all')
  const [selectedSubs, setSelectedSubs] = useState([])
  const [selectedTopics, setSelectedTopics] = useState([])
  const [searchTerm, setSearchTerm] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [useConsolidated, setUseConsolidated] = useState(false)

  // LLM summary
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [summaries, setSummaries] = useState({})
  const [summaryEntities, setSummaryEntities] = useState([])

  // Drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((t, fp) => { setDrawerTitle(t); setDrawerFilters(fp); setDrawerOpen(true) }, [])

  const currentRun = useMemo(() => (runs || []).find(r => r.id === runId), [runs, runId])
  const hasConsolidated = currentRun?.has_consolidated_tags === 1

  // Date params from global filter
  const dateParams = useMemo(() => {
    const p = {}
    if (filters.dateRange?.length === 2) {
      p.date_from = filters.dateRange[0].format('YYYY-MM-DD')
      p.date_to = filters.dateRange[1].format('YYYY-MM-DD')
    }
    return p
  }, [filters.dateRange])

  // Fetch data
  useEffect(() => {
    if (!runId) return
    setLoading(true)
    setSummaries({})
    api.get('/analysis/pipeline-entity-explorer', {
      params: {
        run_id: runId,
        source_level: sourceLevel,
        subreddits: selectedSubs.join(','),
        topics: selectedTopics.join(','),
        search_term: searchTerm,
        use_consolidated: useConsolidated,
        ...dateParams,
      }
    }).then(r => {
      setData(r.data || { entities: [], subreddits: [], topics: [] })
    }).catch(() => setData({ entities: [], subreddits: [], topics: [] }))
      .finally(() => setLoading(false))
  }, [runId, sourceLevel, selectedSubs, selectedTopics, searchTerm, useConsolidated, dateParams])

  const entities = data.entities || []

  // Bar chart
  const barOpt = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 140, right: 20, top: 10, bottom: 20 },
    xAxis: { type: 'value', name: 'Mentions' },
    yAxis: {
      type: 'category',
      data: entities.slice(0, 25).map(e => e.entity).reverse(),
      axisLabel: { width: 120, overflow: 'truncate', fontSize: 11 },
    },
    series: [{
      type: 'bar',
      data: entities.slice(0, 25).map(e => ({
        value: e.count,
        itemStyle: { color: e.avg_score > 0.1 ? '#52c41a' : e.avg_score < -0.1 ? '#ff4d4f' : '#d4a843' }
      })).reverse(),
    }],
  }

  const columns = [
    { title: 'Entity', dataIndex: 'entity', key: 'entity', sorter: (a, b) => a.entity.localeCompare(b.entity),
      render: v => <Text strong>{v}</Text> },
    { title: 'Mentions', dataIndex: 'count', key: 'count', sorter: (a, b) => a.count - b.count, defaultSortOrder: 'descend', width: 90 },
    { title: 'Threads', dataIndex: 'thread_count', key: 'thread_count', sorter: (a, b) => a.thread_count - b.thread_count, width: 80 },
    { title: 'Avg Score', dataIndex: 'avg_score', key: 'avg_score', sorter: (a, b) => a.avg_score - b.avg_score, width: 100,
      render: v => <span style={{ color: v > 0.1 ? '#52c41a' : v < -0.1 ? '#ff4d4f' : '#d4a843', fontWeight: 600 }}>{v?.toFixed(3)}</span> },
    { title: 'Net', dataIndex: 'net_sentiment', key: 'net', sorter: (a, b) => a.net_sentiment - b.net_sentiment, width: 70,
      render: v => <span style={{ color: v > 0 ? '#52c41a' : v < 0 ? '#ff4d4f' : '#8c8c8c' }}>{v > 0 ? '+' : ''}{v?.toFixed(2)}</span> },
    { title: 'Distribution', key: 'dist', width: 200,
      render: (_, r) => {
        const total = r.count || 1
        return (
          <div style={{ display: 'flex', height: 14, borderRadius: 3, overflow: 'hidden', width: '100%' }}>
            {r.positive > 0 && <div style={{ width: `${(r.positive / total) * 100}%`, background: SENT_COLORS.positive }} />}
            {r.neutral > 0 && <div style={{ width: `${(r.neutral / total) * 100}%`, background: SENT_COLORS.neutral }} />}
            {r.mixed > 0 && <div style={{ width: `${(r.mixed / total) * 100}%`, background: SENT_COLORS.mixed }} />}
            {r.negative > 0 && <div style={{ width: `${(r.negative / total) * 100}%`, background: SENT_COLORS.negative }} />}
          </div>
        )
      },
    },
  ]

  const activeFilters = []
  if (selectedSubs.length) activeFilters.push(`Subreddits: ${selectedSubs.join(', ')}`)
  if (selectedTopics.length) activeFilters.push(`Topics: ${selectedTopics.join(', ')}`)
  if (searchTerm) activeFilters.push(`Search: "${searchTerm}"`)

  const clearFilters = () => {
    setSelectedSubs([])
    setSelectedTopics([])
    setSearchTerm('')
    setSearchInput('')
  }

  const runSummary = async () => {
    if (!runId || !entities.length) return
    const ents = summaryEntities.length ? summaryEntities : entities.slice(0, 10).map(e => e.entity)
    setSummaryLoading(true)
    try {
      const r = await api.post('/analysis/pipeline-entity-summary', {
        run_id: runId,
        entities: ents,
        source_level: sourceLevel,
        subreddits: selectedSubs,
        topics: selectedTopics,
        search_term: searchTerm,
        use_consolidated: useConsolidated,
      }, { timeout: 120000 })
      setSummaries(r.data?.summaries || {})
      message.success('Summaries generated')
    } catch { message.error('Summary generation failed') }
    finally { setSummaryLoading(false) }
  }

  return (
    <div style={{ display: 'flex', gap: 16 }}>
      {/* Filter sidebar */}
      <div style={{ width: 240, flexShrink: 0 }}>
        <Card size="small" title="Slice Filters" bodyStyle={{ padding: '8px 12px' }}>
          {/* Source level */}
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Source Level</Text>
          <Radio.Group size="small" value={sourceLevel} onChange={e => setSourceLevel(e.target.value)}
            style={{ marginBottom: 12 }}>
            <Radio.Button value="all">All</Radio.Button>
            <Radio.Button value="post">Posts</Radio.Button>
            <Radio.Button value="comment">Comments</Radio.Button>
          </Radio.Group>

          {/* Search term */}
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>Search in Context</Text>
          <Input.Search
            size="small"
            placeholder="e.g. fees, mobile app..."
            value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            onSearch={v => setSearchTerm(v)}
            allowClear
            onClear={() => setSearchTerm('')}
            style={{ marginBottom: 12 }}
          />

          {/* Subreddit filter */}
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Subreddits ({data.subreddits?.length || 0})
          </Text>
          <Select
            mode="multiple"
            size="small"
            style={{ width: '100%', marginBottom: 12 }}
            placeholder="All subreddits"
            value={selectedSubs}
            onChange={setSelectedSubs}
            maxTagCount={2}
            options={(data.subreddits || []).map(s => ({ value: s.name, label: `r/${s.name} (${s.count})` }))}
            allowClear
          />

          {/* Topic filter */}
          <Text type="secondary" style={{ fontSize: 11, display: 'block', marginBottom: 4 }}>
            Topics ({data.topics?.length || 0})
            {hasConsolidated && (
              <Checkbox
                checked={useConsolidated}
                onChange={e => setUseConsolidated(e.target.checked)}
                style={{ marginLeft: 8, fontSize: 10 }}
              >consolidated</Checkbox>
            )}
          </Text>
          <Select
            mode="multiple"
            size="small"
            style={{ width: '100%', marginBottom: 12 }}
            placeholder="All topics"
            value={selectedTopics}
            onChange={setSelectedTopics}
            maxTagCount={2}
            options={(data.topics || []).slice(0, 40).map(t => ({ value: t.name, label: `${t.name} (${t.count})` }))}
            allowClear
          />

          {activeFilters.length > 0 && (
            <Button size="small" icon={<ClearOutlined />} onClick={clearFilters} block>
              Clear All Filters
            </Button>
          )}
        </Card>
      </div>

      {/* Main content */}
      <div style={{ flex: 1, minWidth: 0 }}>
        <Spin spinning={loading}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <div style={{ fontWeight: 600, fontSize: 16 }}>Entity Explorer</div>
            <Space>
              <ExportHtmlButton page="entities" params={{ run_id: runId, project_id: projectId, source_level: sourceLevel }} />
              {activeFilters.length > 0 && (
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                  {activeFilters.map((f, i) => <Tag key={i} color="blue" style={{ fontSize: 11 }}>{f}</Tag>)}
                </div>
              )}
              <Text type="secondary" style={{ fontSize: 12 }}>{entities.length} entities</Text>
            </Space>
          </div>

          <div style={{ display: 'flex', gap: 16, marginBottom: 16 }}>
            {/* Bar chart */}
            <Card size="small" style={{ flex: 1 }} title="Entity Mentions"
              extra={<Button icon={<DownloadOutlined />} size="small" type="text"
                onClick={() => downloadCSV('entities.csv',
                  ['Entity', 'Mentions', 'Threads', 'Avg Score', 'Net', 'Positive', 'Negative', 'Neutral'],
                  entities.map(e => [e.entity, e.count, e.thread_count, e.avg_score, e.net_sentiment, e.positive, e.negative, e.neutral]))} />}>
              {entities.length > 0 ? (
                <ReactECharts option={barOpt} style={{ height: Math.max(300, Math.min(25, entities.length) * 28 + 40) }}
                  onEvents={{ click: p => {
                    const ent = entities[entities.length - 1 - p.dataIndex]?.entity
                    if (ent) openDrawer(`Entity: ${ent}`, { entity_name: ent })
                  }}} />
              ) : (
                <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>
                  {runId ? 'No entity data for current filters' : 'Select an analysis run'}
                </div>
              )}
            </Card>
          </div>

          {/* Entity table */}
          <Card size="small" title="Entity Details">
            <Table dataSource={entities} columns={columns} rowKey="entity" size="small"
              pagination={{ pageSize: 20, showSizeChanger: true }}
              onRow={r => ({
                onClick: () => openDrawer(`Entity: ${r.entity}`, { entity_name: r.entity }),
                style: { cursor: 'pointer' },
              })} />
          </Card>

          {/* LLM Summary */}
          <Card size="small" style={{ marginTop: 16 }}
            title={<span>AI Entity Summary {summaryLoading && <Spin size="small" style={{ marginLeft: 8 }} />}</span>}
            extra={
              <Space>
                <Select
                  mode="multiple"
                  size="small"
                  style={{ minWidth: 200 }}
                  placeholder="Top 10 entities (or pick)"
                  value={summaryEntities}
                  onChange={setSummaryEntities}
                  maxTagCount={3}
                  options={entities.slice(0, 30).map(e => ({ value: e.entity, label: e.entity }))}
                  allowClear
                />
                <Button type="primary" size="small" icon={<ThunderboltOutlined />}
                  loading={summaryLoading} disabled={!runId || !entities.length}
                  onClick={runSummary}>
                  Summarize
                </Button>
              </Space>
            }>
            <Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
              Generate LLM sentiment summaries for selected entities under the current slice filters.
              {activeFilters.length > 0 && <> Active: {activeFilters.join(', ')}</>}
            </Paragraph>
            {Object.keys(summaries).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {Object.entries(summaries).map(([ent, text]) => (
                  <Card key={ent} size="small" style={{ background: '#fafafa' }}>
                    <Text strong>{ent}</Text>
                    <Paragraph style={{ fontSize: 12, margin: '4px 0 0 0', whiteSpace: 'pre-wrap' }}>{text}</Paragraph>
                  </Card>
                ))}
              </div>
            )}
            {!Object.keys(summaries).length && !summaryLoading && (
              <Text type="secondary" style={{ fontSize: 12 }}>Click "Summarize" to generate entity summaries with current filters.</Text>
            )}
          </Card>
        </Spin>

        <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
          title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
      </div>
    </div>
  )
}
