import { useEffect, useState, useCallback, useMemo } from 'react'
import { Row, Col, Card, Spin, Empty, Button } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

export default function Trends() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [topicTrend, setTopicTrend] = useState([])
  const [sentimentTrend, setSentimentTrend] = useState([])
  const [mentions, setMentions] = useState({ daily: [] })

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title); setDrawerFilters(fp); setDrawerOpen(true)
  }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    const p = { project_id: projectId, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) }

    Promise.all([
      api.get('/analysis/topic-trends', { params: p }).catch(() => ({ data: [] })),
      api.get('/analysis/sentiment-trend', { params: p }).catch(() => ({ data: [] })),
      api.get('/overview/mentions', { params: filtersToParams(filters) }).catch(() => ({ data: { daily: [] } })),
    ]).then(([topicR, sentR, mentR]) => {
      setTopicTrend(Array.isArray(topicR.data) ? topicR.data : [])
      setSentimentTrend(Array.isArray(sentR.data) ? sentR.data : [])
      setMentions(mentR.data)
      setLoading(false)
    })
  }, [filters.keyword, filters.source, filters.dateRange, projectId, runId])

  // Extract all topic names from data, optionally filtered by sidebar selection
  const allTopicNames = [...new Set(topicTrend.flatMap(d => Object.keys(d).filter(k => k !== 'date')))]
  const topicNames = selectedTopics?.length ? allTopicNames.filter(n => selectedTopics.includes(n)) : allTopicNames
  const TOPIC_COLORS = ['#d4a843', '#5b8c5a', '#4a90d9', '#d94a4a', '#9b59b6', '#e67e22', '#1abc9c', '#e74c3c']

  const topicChartOpt = {
    tooltip: { trigger: 'axis' },
    legend: { data: topicNames, bottom: 0 },
    xAxis: { type: 'category', data: topicTrend.map(d => d.date) },
    yAxis: { type: 'value', name: '% of Daily Mentions', max: 100 },
    series: topicNames.map((name, i) => ({
      name, type: 'line', smooth: true, stack: 'total', areaStyle: {},
      data: topicTrend.map(d => d[name] || 0),
      color: TOPIC_COLORS[i % TOPIC_COLORS.length],
    })),
  }

  const sentimentChartOpt = {
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: sentimentTrend.map(d => d.date) },
    yAxis: [
      { type: 'value', name: 'Avg Score', min: -1, max: 1 },
      { type: 'value', name: 'Post Count', splitLine: { show: false } },
    ],
    series: [
      {
        name: 'Avg Sentiment', type: 'line', smooth: true,
        data: sentimentTrend.map(d => d.avg_score), color: '#d4a843',
        markLine: { data: [{ yAxis: 0, lineStyle: { color: '#ccc', type: 'dashed' } }] },
      },
      {
        name: 'Post Count', type: 'bar', yAxisIndex: 1,
        data: sentimentTrend.map(d => d.count), color: 'rgba(212,168,67,0.25)',
      },
    ],
  }

  const mentionsChartOpt = {
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: mentions.daily.map(d => d.date) },
    yAxis: { type: 'value', name: 'Mentions' },
    series: [{ type: 'bar', data: mentions.daily.map(d => d.count), color: '#d4a843' }],
  }

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Timeline Trends</div>

      <Row gutter={[16, 16]}>
        <Col span={24}>
          <Card title="Mentions Over Time" extra={
            <Button icon={<DownloadOutlined />} size="small" onClick={() =>
              downloadCSV('mentions_over_time.csv', ['Date', 'Count'],
                mentions.daily.map(d => [d.date, d.count]))} />}>
            {mentions.daily.length > 0 ? (
              <ReactECharts option={mentionsChartOpt} style={{ height: 250 }}
                onEvents={{ click: p => openDrawer(`Mentions: ${p.name}`, { date: p.name }) }} />
            ) : <Empty description="No mentions data" />}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="Sentiment Trend" extra={
            <Button icon={<DownloadOutlined />} size="small" onClick={() =>
              downloadCSV('sentiment_trend.csv', ['Date', 'Avg Score', 'Count'],
                sentimentTrend.map(d => [d.date, d.avg_score, d.count]))} />}>
            {sentimentTrend.length > 0 ? (
              <ReactECharts option={sentimentChartOpt} style={{ height: 300 }}
                onEvents={{ click: p => openDrawer(`Sentiment: ${p.name}`, { date: p.name }) }} />
            ) : <Empty description="No sentiment trend data" />}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="Topic Trends (% of Daily Mentions)" extra={
            <Button icon={<DownloadOutlined />} size="small" onClick={() =>
              downloadCSV('topic_trends.csv', ['Date', ...topicNames],
                topicTrend.map(d => [d.date, ...topicNames.map(n => d[n] || 0)]))} />}>
            {topicTrend.length > 0 ? (
              <ReactECharts option={topicChartOpt} style={{ height: 350 }}
                onEvents={{ click: p => openDrawer(`${p.seriesName}: ${p.name}`, { topic_name: p.seriesName, date: p.name }) }} />
            ) : <Empty description="No topic data — run topic classification first" />}
          </Card>
        </Col>
      </Row>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
