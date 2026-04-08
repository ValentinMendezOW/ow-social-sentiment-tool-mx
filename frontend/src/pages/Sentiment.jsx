import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Statistic, Spin, Select, Table, Tag, Modal, Button, Space, Tooltip } from 'antd'
import { DownloadOutlined, LineChartOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

const COLORS = { positive: '#52c41a', negative: '#ff4d4f', neutral: '#8c8c8c', mixed: '#faad14' }

export default function Sentiment() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [dist, setDist] = useState({ total: 0, net_sentiment: 0, distribution: [] })
  const [trend, setTrend] = useState([])
  const [aspects, setAspects] = useState([])
  const [topicSentiment, setTopicSentiment] = useState([])
  const [stance, setStance] = useState('negative')

  // Posts drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})

  // Sentiment Over Time modal
  const [sotModalOpen, setSotModalOpen] = useState(false)
  const [sotTopic, setSotTopic] = useState(null)
  const [sotData, setSotData] = useState([])
  const [sotLoading, setSotLoading] = useState(false)

  // Client-side topic filter from sidebar
  const filteredTopicSentiment = useMemo(() => {
    if (!selectedTopics?.length) return topicSentiment
    return topicSentiment.filter(r => selectedTopics.includes(r.topic))
  }, [topicSentiment, selectedTopics])

  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title)
    setDrawerFilters(fp)
    setDrawerOpen(true)
  }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    const p = { project_id: projectId, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) }

    Promise.all([
      api.get('/analysis/sentiment-distribution', { params: p }).catch(() => ({ data: { total: 0, net_sentiment: 0, distribution: [] } })),
      api.get('/analysis/sentiment-trend', { params: p }).catch(() => ({ data: [] })),
      api.get('/analysis/top-aspects', { params: { ...p, stance, limit: 10 } }).catch(() => ({ data: [] })),
      api.get('/analysis/sentiment-by-topic', { params: p }).catch(() => ({ data: [] })),
    ]).then(([distR, trendR, aspR, topicR]) => {
      setDist(distR.data)
      setTrend(Array.isArray(trendR.data) ? trendR.data : [])
      setAspects(Array.isArray(aspR.data) ? aspR.data : [])
      setTopicSentiment(Array.isArray(topicR.data) ? topicR.data : [])
      setLoading(false)
    })
  }, [filters.keyword, filters.source, filters.dateRange, stance, projectId, runId])

  useEffect(() => {
    if (!projectId) return
    api.get('/analysis/top-aspects', { params: { project_id: projectId, stance, limit: 10, ...(runId ? { run_id: runId } : {}) } })
      .then(r => setAspects(Array.isArray(r.data) ? r.data : []))
      .catch(() => {})
  }, [stance, runId])

  const openSentimentOverTime = (topicName) => {
    setSotTopic(topicName)
    setSotLoading(true)
    setSotModalOpen(true)
    const p = { project_id: projectId, topic_name: topicName, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) }
    api.get('/analysis/sentiment-over-time-by-topic', { params: p })
      .then(r => { setSotData(Array.isArray(r.data) ? r.data : []); setSotLoading(false) })
      .catch(() => { setSotData([]); setSotLoading(false) })
  }

  const pieOption = {
    tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
    legend: { bottom: 0 },
    series: [{
      type: 'pie', radius: ['45%', '70%'],
      data: dist.distribution.map(d => ({
        value: d.count, name: d.label,
        itemStyle: { color: COLORS[d.label] || '#d4a843' },
      })),
      label: { show: true, formatter: '{b}\n{d}%' },
    }],
  }

  const trendOption = {
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: trend.map(t => t.date) },
    yAxis: { type: 'value', name: 'Avg Score', min: -1, max: 1 },
    series: [{
      type: 'line', data: trend.map(t => t.avg_score), smooth: true, color: '#d4a843',
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: 'rgba(212,168,67,0.3)' }, { offset: 1, color: 'rgba(212,168,67,0.05)' }] } },
      markLine: { data: [{ yAxis: 0, lineStyle: { color: '#999', type: 'dashed' } }] },
    }],
  }

  const aspectOption = {
    tooltip: { trigger: 'axis' },
    grid: { left: 120, right: 40 },
    xAxis: { type: 'value', name: 'Weighted Score' },
    yAxis: { type: 'category', data: aspects.map(a => a.category).reverse() },
    series: [{
      type: 'bar', data: aspects.map(a => a.total_score).reverse(),
      color: stance === 'negative' ? '#ff4d4f' : '#52c41a',
      label: { show: true, position: 'right', formatter: '{c}' },
    }],
  }

  const sotOption = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: ['Positive', 'Neutral', 'Negative', 'Mixed'], bottom: 0 },
    xAxis: { type: 'category', data: sotData.map(d => d.date) },
    yAxis: { type: 'value', name: 'Posts' },
    series: [
      { name: 'Positive', type: 'bar', stack: 'total', data: sotData.map(d => d.positive), color: COLORS.positive },
      { name: 'Neutral', type: 'bar', stack: 'total', data: sotData.map(d => d.neutral), color: COLORS.neutral },
      { name: 'Negative', type: 'bar', stack: 'total', data: sotData.map(d => d.negative), color: COLORS.negative },
      { name: 'Mixed', type: 'bar', stack: 'total', data: sotData.map(d => d.mixed), color: COLORS.mixed },
    ],
  }

  const topicColumns = [
    { title: 'Topic Group', dataIndex: 'topic_group', width: 140,
      render: v => v || <span style={{ color: '#ccc' }}>—</span> },
    { title: 'Topic', dataIndex: 'topic', width: 180,
      render: t => <a onClick={() => openDrawer(`Topic: ${t}`, { topic_name: t })}>{t}</a> },
    { title: 'Mentions', dataIndex: 'mentions', width: 90, align: 'right',
      sorter: (a, b) => a.mentions - b.mentions, defaultSortOrder: 'descend' },
    { title: 'Sentiment Breakdown', key: 'breakdown', width: 280,
      render: (_, r) => {
        const total = r.mentions || 1
        const pPct = Math.round(r.positive / total * 100)
        const nPct = Math.round(r.negative / total * 100)
        const neuPct = Math.round(r.neutral / total * 100)
        const mPct = Math.max(0, 100 - pPct - nPct - neuPct)
        return (
          <div style={{ display: 'flex', height: 20, borderRadius: 3, overflow: 'hidden', cursor: 'pointer' }}>
            {pPct > 0 && <Tooltip title={`Positive: ${r.positive} (${pPct}%)`}>
              <div onClick={() => openDrawer(`${r.topic} — Positive`, { topic_name: r.topic, sentiment: 'positive' })}
                style={{ width: `${pPct}%`, background: COLORS.positive, minWidth: pPct > 2 ? 16 : 0, textAlign: 'center', color: '#fff', fontSize: 11, lineHeight: '20px' }}>
                {pPct > 8 ? `${pPct}%` : ''}</div></Tooltip>}
            {neuPct > 0 && <Tooltip title={`Neutral: ${r.neutral} (${neuPct}%)`}>
              <div onClick={() => openDrawer(`${r.topic} — Neutral`, { topic_name: r.topic, sentiment: 'neutral' })}
                style={{ width: `${neuPct}%`, background: COLORS.neutral, textAlign: 'center', color: '#fff', fontSize: 11, lineHeight: '20px' }}>
                {neuPct > 8 ? `${neuPct}%` : ''}</div></Tooltip>}
            {nPct > 0 && <Tooltip title={`Negative: ${r.negative} (${nPct}%)`}>
              <div onClick={() => openDrawer(`${r.topic} — Negative`, { topic_name: r.topic, sentiment: 'negative' })}
                style={{ width: `${nPct}%`, background: COLORS.negative, minWidth: nPct > 2 ? 16 : 0, textAlign: 'center', color: '#fff', fontSize: 11, lineHeight: '20px' }}>
                {nPct > 8 ? `${nPct}%` : ''}</div></Tooltip>}
            {mPct > 0 && <Tooltip title={`Mixed: ${r.mixed} (${mPct}%)`}>
              <div style={{ width: `${mPct}%`, background: COLORS.mixed }} /></Tooltip>}
          </div>
        )
      },
    },
    { title: '', key: 'sot', width: 50, align: 'center',
      render: (_, r) => <Tooltip title="Sentiment Over Time">
        <Button type="link" icon={<LineChartOutlined />} size="small" onClick={() => openSentimentOverTime(r.topic)} />
      </Tooltip> },
    { title: 'Sentiment Index', dataIndex: 'sentiment_index', width: 130, align: 'right',
      sorter: (a, b) => a.sentiment_index - b.sentiment_index,
      render: v => <span style={{ color: v >= 0 ? '#52c41a' : '#ff4d4f', fontWeight: 600 }}>
        {v >= 0 ? '▲' : '▼'} {v.toFixed(3)}</span> },
    { title: 'Rationale', dataIndex: 'rationale', width: 200, ellipsis: true,
      render: v => v ? <Tooltip title={v}><span style={{ color: '#666', fontSize: 12 }}>{v}</span></Tooltip> : null },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Sentiment &amp; Rating</div>

      <Row gutter={[16, 16]}>
        <Col span={6}><Card size="small"><Statistic title="Total Analyzed" value={dist.total} /></Card></Col>
        <Col span={6}><Card size="small">
          <Statistic title="Net Sentiment" value={dist.net_sentiment} precision={3}
            valueStyle={{ color: dist.net_sentiment >= 0 ? '#52c41a' : '#ff4d4f' }}
            prefix={dist.net_sentiment >= 0 ? '▲' : '▼'} /></Card></Col>
        <Col span={6}><Card size="small" style={{ cursor: 'pointer' }}
          onClick={() => openDrawer('Positive Posts', { sentiment: 'positive' })}>
          <Statistic title="Positive" value={dist.distribution.find(d => d.label === 'positive')?.count || 0}
            valueStyle={{ color: '#52c41a' }} /></Card></Col>
        <Col span={6}><Card size="small" style={{ cursor: 'pointer' }}
          onClick={() => openDrawer('Negative Posts', { sentiment: 'negative' })}>
          <Statistic title="Negative" value={dist.distribution.find(d => d.label === 'negative')?.count || 0}
            valueStyle={{ color: '#ff4d4f' }} /></Card></Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={10}>
          <Card title="Sentiment Distribution" size="small"
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('sentiment_distribution.csv', ['Label', 'Count', '%'],
                dist.distribution.map(d => [d.label, d.count, d.percentage]))} />}>
            <ReactECharts option={pieOption} style={{ height: 300 }}
              onEvents={{ click: p => openDrawer(`Sentiment: ${p.name}`, { sentiment: p.name }) }} />
          </Card>
        </Col>
        <Col span={14}>
          <Card title="Sentiment Trend Over Time" size="small"
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('sentiment_trend.csv', ['Date', 'Avg Score', 'Count'],
                trend.map(t => [t.date, t.avg_score, t.count]))} />}>
            {trend.length > 0
              ? <ReactECharts option={trendOption} style={{ height: 300 }} />
              : <div style={{ textAlign: 'center', padding: 50, color: '#999' }}>No trend data</div>}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="Sentiment by Topic" size="small"
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('sentiment_by_topic.csv',
                ['Topic Group', 'Topic', 'Mentions', 'Positive', 'Neutral', 'Negative', 'Mixed', 'Index'],
                filteredTopicSentiment.map(r => [r.topic_group, r.topic, r.mentions, r.positive, r.neutral, r.negative, r.mixed, r.sentiment_index]))} />}>
            {filteredTopicSentiment.length > 0
              ? <Table dataSource={filteredTopicSentiment} columns={topicColumns} rowKey="topic"
                  size="small" pagination={{ pageSize: 15 }} />
              : <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>Run analysis to see per-topic sentiment</div>}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="Top Aspect Categories" size="small"
            extra={<Space>
              <Select value={stance} onChange={setStance} style={{ width: 130 }} size="small"
                options={[{ value: 'negative', label: 'Negative' }, { value: 'positive', label: 'Positive' }]} />
              <Button icon={<DownloadOutlined />} size="small" type="text"
                onClick={() => downloadCSV('aspects.csv', ['Category', 'Score', 'Count'],
                  aspects.map(a => [a.category, a.total_score, a.count]))} /></Space>}>
            {aspects.length > 0
              ? <ReactECharts option={aspectOption} style={{ height: 280 }} />
              : <div style={{ textAlign: 'center', padding: 50, color: '#999' }}>No aspect data</div>}
          </Card>
        </Col>
      </Row>

      <Modal open={sotModalOpen} onCancel={() => setSotModalOpen(false)} footer={null}
        width={750} title={`Sentiment Over Time — ${sotTopic}`}>
        <Spin spinning={sotLoading}>
          {sotData.length > 0
            ? <ReactECharts option={sotOption} style={{ height: 350 }} />
            : <div style={{ textAlign: 'center', padding: 60, color: '#999' }}>No data</div>}
        </Spin>
      </Modal>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
