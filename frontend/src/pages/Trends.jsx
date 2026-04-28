import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Spin, Empty, Button, Tag, Space, Typography, Radio, Checkbox } from 'antd'
import { DownloadOutlined, FilterOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text } = Typography

const ENTITY_COLORS = [
  '#1890ff', '#52c41a', '#ff4d4f', '#faad14', '#722ed1',
  '#13c2c2', '#eb2f96', '#fa8c16', '#2f54eb', '#a0d911',
  '#597ef7', '#36cfc9', '#f759ab', '#ffc53d', '#73d13d',
]

export default function Trends() {
  const { filters, selectedTopics, projectId, runId, runs, project } = useOutletContext()
  const mainEntity = project?.target_company || ''
  const [loading, setLoading] = useState(false)

  // Data
  const [sentimentTrend, setSentimentTrend] = useState([])
  const [entitySentiment, setEntitySentiment] = useState([])
  const [topicTrend, setTopicTrend] = useState([])
  const [pipelineHasDates, setPipelineHasDates] = useState(true)

  // Controls
  const [bucket, setBucket] = useState('weekly')
  const [sourceLevel, setSourceLevel] = useState('thread')
  const [dataSource, setDataSource] = useState('auto')

  // Filters
  const [selectedEntities, setSelectedEntities] = useState([])
  const [selectedTags, setSelectedTags] = useState([])

  // Drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  // Run detection
  const selectedRun = runs?.find(r => r.id === runId)
  const hasPipeline = (
    selectedRun?.steps?.includes('pipeline') ||
    (selectedRun?.capabilities?.sentiment || 0) > 0 ||
    (selectedRun?.capabilities?.entity_sentiment || 0) > 0
  )
  const hasConsolidated = selectedRun?.has_consolidated_tags || false
  const usePipeline = dataSource === 'pipeline' || (dataSource === 'auto' && hasPipeline)

  // Fetch core data (entity sentiment + topic trends) — independent of tag filter
  useEffect(() => {
    if (!projectId) return
    setLoading(true)

    if (usePipeline && runId) {
      Promise.all([
        api.get('/analysis/pipeline-sentiment-trend', { params: { run_id: runId, source_level: sourceLevel, bucket } }).catch(() => ({ data: { has_dates: false, data: [] } })),
        api.get('/analysis/pipeline-entity-sentiment-trend', { params: { run_id: runId, source_level: sourceLevel, bucket } }).catch(() => ({ data: { has_dates: false, data: [] } })),
        api.get('/analysis/pipeline-topic-trends', { params: { run_id: runId, bucket, ...(hasConsolidated ? { use_consolidated: true } : {}) } }).catch(() => ({ data: { has_dates: false, data: [] } })),
      ]).then(([sentR, entSentR, topicR]) => {
        const unwrap = (r) => {
          const d = r.data
          if (d && typeof d === 'object' && 'data' in d) return d
          return { has_dates: true, data: Array.isArray(d) ? d : [] }
        }
        const sent = unwrap(sentR), entSent = unwrap(entSentR), topic = unwrap(topicR)
        setPipelineHasDates(sent.has_dates || entSent.has_dates || topic.has_dates)
        setSentimentTrend(sent.data)
        setEntitySentiment(entSent.data)
        setTopicTrend(topic.data)
        setLoading(false)
      })
    } else {
      const p = { project_id: projectId, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) }
      api.get('/analysis/sentiment-trend', { params: p }).catch(() => ({ data: [] }))
        .then(sentR => {
          setSentimentTrend(Array.isArray(sentR.data) ? sentR.data : [])
          setEntitySentiment([])
          setTopicTrend([])
          setLoading(false)
        })
    }
  }, [filters.keyword, filters.source, filters.dateRange, projectId, runId, usePipeline, sourceLevel, bucket])

  // Re-fetch only sentiment when tag filter changes (debounced)
  useEffect(() => {
    if (!usePipeline || !runId || !selectedTags.length) return
    const timer = setTimeout(() => {
      api.get('/analysis/pipeline-sentiment-trend', {
        params: { run_id: runId, source_level: sourceLevel, bucket, tags: selectedTags.join(',') }
      }).then(r => {
        const d = r.data
        const sent = (d && typeof d === 'object' && 'data' in d) ? d : { data: Array.isArray(d) ? d : [] }
        setSentimentTrend(sent.data)
      }).catch(() => {})
    }, 400)
    return () => clearTimeout(timer)
  }, [selectedTags.join(','), runId, sourceLevel, bucket, usePipeline])

  // --- Derive entity names from entity-sentiment data (sorted by mention count) ---
  const allEntityNames = useMemo(() => {
    const counts = {}
    for (const d of entitySentiment) {
      for (const [name, data] of Object.entries(d.entities || {})) {
        counts[name] = (counts[name] || 0) + (data.count || 0)
      }
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(e => e[0])
  }, [entitySentiment])

  // --- Derive topic/tag names from topic trend data (top 30 by total %) ---
  const allTopicNames = useMemo(() => {
    const counts = {}
    for (const d of topicTrend) {
      for (const k of Object.keys(d)) {
        if (k === 'date') continue
        counts[k] = (counts[k] || 0) + (d[k] || 0)
      }
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 30).map(e => e[0])
  }, [topicTrend])

  // Active filters — default to main entity if configured and present, else top 8
  const filteredEntities = useMemo(() => {
    if (selectedEntities.length > 0) return selectedEntities
    if (mainEntity && allEntityNames.includes(mainEntity)) return [mainEntity]
    return allEntityNames.slice(0, 8)
  }, [selectedEntities, mainEntity, allEntityNames])

  // --- Chart 1: Entity Sentiment Over Time (line chart) ---
  const entitySentimentOpt = useMemo(() => {
    if (!entitySentiment.length || !filteredEntities.length) return null
    const dates = entitySentiment.map(d => d.date)
    return {
      tooltip: {
        trigger: 'axis',
        formatter: params => {
          let tip = `<b>${params[0]?.axisValue}</b><br/>`
          for (const p of params) {
            if (p.value != null) tip += `${p.marker} ${p.seriesName}: ${p.value.toFixed(2)}<br/>`
          }
          return tip
        },
      },
      legend: { type: 'scroll', bottom: 0, data: filteredEntities },
      grid: { left: 50, right: 20, top: 30, bottom: 50 },
      xAxis: { type: 'category', data: dates, axisLabel: { rotate: 30 } },
      yAxis: { type: 'value', name: 'Avg Sentiment', min: -1, max: 1 },
      series: filteredEntities.map((entity, i) => ({
        name: entity, type: 'line', smooth: true, connectNulls: true,
        data: entitySentiment.map(d => d.entities?.[entity]?.avg_score ?? null),
        color: ENTITY_COLORS[i % ENTITY_COLORS.length],
        lineStyle: { width: 2 }, symbol: 'circle', symbolSize: 4,
      })),
    }
  }, [entitySentiment, filteredEntities])

  // --- Chart 2: Overall Sentiment + Mention Count (grey bars + line) ---
  const sentimentOpt = useMemo(() => {
    if (!sentimentTrend.length) return null
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 50, right: 50, top: 30, bottom: 30 },
      xAxis: { type: 'category', data: sentimentTrend.map(d => d.date), axisLabel: { rotate: 30 } },
      yAxis: [
        { type: 'value', name: 'Avg Score', min: -1, max: 1 },
        { type: 'value', name: 'Thread Count', splitLine: { show: false } },
      ],
      series: [
        {
          name: 'Thread Count', type: 'bar', yAxisIndex: 1,
          data: sentimentTrend.map(d => d.count),
          color: 'rgba(180,180,180,0.35)', barMaxWidth: 40,
        },
        {
          name: 'Avg Sentiment', type: 'line', smooth: true,
          data: sentimentTrend.map(d => d.avg_score), color: '#d4a843',
          lineStyle: { width: 2.5 },
          markLine: { data: [{ yAxis: 0, lineStyle: { color: '#ccc', type: 'dashed' } }], silent: true },
        },
      ],
    }
  }, [sentimentTrend])

  // --- Aggregate fallback charts (no dates) ---
  const aggEntityOpt = useMemo(() => {
    if (!entitySentiment.length || entitySentiment[0]?.date !== 'aggregate') return null
    const entities = Object.entries(entitySentiment[0]?.entities || {})
      .sort((a, b) => b[1].count - a[1].count)
      .filter(([name]) => !selectedEntities.length || selectedEntities.includes(name))
      .slice(0, 20)
    if (!entities.length) return null
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 140, right: 30, top: 20, bottom: 30 },
      xAxis: { type: 'value', name: 'Avg Sentiment', min: -1, max: 1 },
      yAxis: { type: 'category', data: entities.map(e => e[0]), inverse: true },
      series: [{
        type: 'bar',
        data: entities.map(([, data]) => ({
          value: data.avg_score,
          itemStyle: { color: data.avg_score >= 0 ? '#52c41a' : '#ff4d4f' },
        })),
        label: { show: true, position: 'right', formatter: p => p.value.toFixed(2) },
      }],
    }
  }, [entitySentiment, selectedEntities])

  const aggSentimentOpt = useMemo(() => {
    if (!sentimentTrend.length || sentimentTrend[0]?.date !== 'aggregate') return null
    const labels = ['positive', 'neutral', 'negative', 'mixed'].filter(l => sentimentTrend[0]?.[l])
    if (!labels.length) return null
    return {
      tooltip: { trigger: 'axis' },
      grid: { left: 80, right: 16, top: 20, bottom: 30 },
      xAxis: { type: 'value', name: 'Count' },
      yAxis: { type: 'category', data: labels },
      series: [{
        type: 'bar',
        data: labels.map(l => ({
          value: sentimentTrend[0][l] || 0,
          itemStyle: { color: l === 'positive' ? '#52c41a' : l === 'negative' ? '#ff4d4f' : l === 'mixed' ? '#faad14' : '#8c8c8c' },
        })),
      }],
    }
  }, [sentimentTrend])

  const isAggregate = usePipeline && !pipelineHasDates

  return (
    <Spin spinning={loading}>
      {/* Header */}
      <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>
          {isAggregate ? 'Aggregate Analysis' : 'Timeline Trends'}
        </span>
        <Space size="middle">
          {isAggregate && (
            <Tag color="orange">No date data — run Backfill Dates in Meta-Analysis, then reload.</Tag>
          )}
          {!isAggregate && usePipeline && (
            <Radio.Group size="small" value={bucket} onChange={e => setBucket(e.target.value)}
              buttonStyle="solid">
              <Radio.Button value="daily">Daily</Radio.Button>
              <Radio.Button value="weekly">Weekly</Radio.Button>
              <Radio.Button value="monthly">Monthly</Radio.Button>
            </Radio.Group>
          )}
          {hasPipeline && (
            <span>
              <Text type="secondary" style={{ fontSize: 11, marginRight: 4 }}>Level:</Text>
              <Radio.Group size="small" value={sourceLevel} onChange={e => setSourceLevel(e.target.value)}>
                <Radio.Button value="thread">Thread</Radio.Button>
                <Radio.Button value="poster">Poster</Radio.Button>
                <Radio.Button value="all">All</Radio.Button>
              </Radio.Group>
            </span>
          )}
          <Tag color={usePipeline ? 'blue' : 'default'} style={{ cursor: 'pointer' }}
            onClick={() => setDataSource(prev => prev === 'auto' ? (hasPipeline ? 'classic' : 'pipeline') : prev === 'pipeline' ? 'classic' : hasPipeline ? 'pipeline' : 'auto')}>
            {usePipeline ? 'LLM Pipeline' : 'Classic Analysis'}
          </Tag>
          <ExportHtmlButton page="trends" params={{ run_id: runId, project_id: projectId, bucket, source_level: sourceLevel }} />
        </Space>
      </div>

      <Row gutter={16} style={{ flexWrap: 'nowrap' }}>
        {/* Left sidebar filters */}
        {usePipeline && (
          <Col flex="240px" style={{ minWidth: 240, maxWidth: 240 }}>
            <div style={{ position: 'sticky', top: 8 }}>
            <Card size="small" title={<><FilterOutlined /> Filters</>}
              bodyStyle={{ maxHeight: 'calc(100vh - 200px)', overflow: 'auto' }}>
              {/* Entity filter */}
              {allEntityNames.length > 0 && (
                <div style={{ marginBottom: 16 }}>
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>Entities</Text>
                  <div style={{ marginBottom: 6 }}>
                    <Button size="small" type="link" style={{ padding: 0, fontSize: 11 }}
                      onClick={() => setSelectedEntities([])}>
                      {selectedEntities.length ? 'Clear' : `Showing top ${Math.min(8, allEntityNames.length)}`}
                    </Button>
                  </div>
                  <Checkbox.Group value={selectedEntities} onChange={setSelectedEntities}
                    style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {allEntityNames.map(name => (
                      <Checkbox key={name} value={name} style={{ fontSize: 12, marginLeft: 0 }}>{name}</Checkbox>
                    ))}
                  </Checkbox.Group>
                </div>
              )}
              {/* Topic/Tag filter */}
              {allTopicNames.length > 0 && (
                <div>
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>Topics / Tags</Text>
                  <div style={{ marginBottom: 6 }}>
                    <Button size="small" type="link" style={{ padding: 0, fontSize: 11 }}
                      onClick={() => setSelectedTags([])}>
                      {selectedTags.length ? 'Clear' : 'All shown'}
                    </Button>
                  </div>
                  <Checkbox.Group value={selectedTags} onChange={setSelectedTags}
                    style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                    {allTopicNames.map(name => (
                      <Checkbox key={name} value={name} style={{ fontSize: 12, marginLeft: 0 }}>{name}</Checkbox>
                    ))}
                  </Checkbox.Group>
                </div>
              )}
              {allEntityNames.length === 0 && allTopicNames.length === 0 && (
                <Empty description="No filter data" image={Empty.PRESENTED_IMAGE_SIMPLE} />
              )}
            </Card>
            </div>
          </Col>
        )}

        {/* Main charts area */}
        <Col flex="1" style={{ minWidth: 0 }}>
          {/* Chart 1: Entity Sentiment Over Time */}
          {usePipeline && (
            <Card size="small" style={{ marginBottom: 16 }}
              title="Entity Sentiment Over Time"
              extra={<Button icon={<DownloadOutlined />} size="small" onClick={() => {
                if (!entitySentiment.length) return
                downloadCSV('entity_sentiment_trend.csv',
                  ['Date', ...filteredEntities],
                  entitySentiment.map(d => [d.date, ...filteredEntities.map(e => d.entities?.[e]?.avg_score ?? '')]))
              }} />}>
              {isAggregate && aggEntityOpt ? (
                <ReactECharts option={aggEntityOpt} style={{ height: 350 }} notMerge />
              ) : entitySentimentOpt ? (
                <ReactECharts option={entitySentimentOpt} style={{ height: 350 }} notMerge />
              ) : (
                <Empty description="No entity sentiment data — ensure Entity Sentiment is enabled in pipeline config" />
              )}
            </Card>
          )}

          {/* Chart 2: Overall Sentiment + Mention Count */}
          <Card size="small"
            title={isAggregate ? 'Sentiment Distribution' : 'Sentiment Trend'}
            extra={<Button icon={<DownloadOutlined />} size="small" onClick={() =>
              downloadCSV('sentiment_trend.csv', ['Date', 'Avg Score', 'Count'],
                sentimentTrend.map(d => [d.date, d.avg_score, d.count]))} />}>
            {isAggregate && aggSentimentOpt ? (
              <ReactECharts option={aggSentimentOpt} style={{ height: 250 }} notMerge />
            ) : sentimentOpt ? (
              <ReactECharts option={sentimentOpt} style={{ height: 300 }} notMerge
                onEvents={{ click: p => openDrawer(`Sentiment: ${p.name}`, { date: p.name }) }} />
            ) : (
              <Empty description="No sentiment data" />
            )}
          </Card>
        </Col>
      </Row>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
