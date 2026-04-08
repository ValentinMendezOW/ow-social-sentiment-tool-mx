import { useEffect, useState, useCallback } from 'react'
import { Row, Col, Card, Statistic, Spin, Button } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

export default function Overview() {
  const { filters, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [mentions, setMentions] = useState({ total_mentions: 0, daily: [] })
  const [sources, setSources] = useState({ total: 0, sources: [] })
  const [topWords, setTopWords] = useState([])
  const [topTopics, setTopTopics] = useState([])
  const [summaries, setSummaries] = useState(null)

  // Posts drawer
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})

  const openDrawer = useCallback((title, fp) => {
    setDrawerTitle(title)
    setDrawerFilters(fp)
    setDrawerOpen(true)
  }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    const params = filtersToParams(filters)

    Promise.all([
      api.get('/overview/mentions', { params: { ...params, project_id: projectId } }).catch(() => ({ data: { total_mentions: 0, daily: [] } })),
      api.get('/overview/volume-by-source', { params: { ...params, project_id: projectId } }).catch(() => ({ data: { total: 0, sources: [] } })),
      api.get('/overview/top-words', { params: { ...params, project_id: projectId } }).catch(() => ({ data: [] })),
      api.get('/overview/top-topics', { params: { ...params, project_id: projectId } }).catch(() => ({ data: [] })),
      api.get('/analysis/summaries', { params: { project_id: projectId, ...(runId ? { run_id: runId } : {}) } }).catch(() => ({ data: null })),
    ]).then(([mentionsRes, sourcesRes, wordsRes, topicsRes, summariesRes]) => {
      setMentions(mentionsRes.data)
      setSources(sourcesRes.data)
      setTopWords(wordsRes.data)
      setTopTopics(Array.isArray(topicsRes.data) ? topicsRes.data : [])
      setSummaries(summariesRes.data)
      setLoading(false)
    })
  }, [filters.keyword, filters.source, filters.dateRange, projectId, runId])

  const mentionsChart = {
    tooltip: { trigger: 'axis' },
    xAxis: { type: 'category', data: mentions.daily.map(d => d.date) },
    yAxis: { type: 'value', name: 'Mentions' },
    series: [{ type: 'line', data: mentions.daily.map(d => d.count), smooth: true, color: '#d4a843' }],
  }

  const sourceChart = {
    tooltip: { trigger: 'item' },
    series: [{
      type: 'pie', radius: ['50%', '70%'],
      data: sources.sources.map(s => ({ value: s.count, name: `${s.source} (${s.count})` })),
      color: ['#d4a843', '#5b8c5a', '#4a90d9', '#d94a4a'],
      label: { show: true },
    }],
  }

  const SENT_COLORS = { positive: '#5b8c5a', negative: '#d94a4a', neutral: '#d4a843', mixed: '#9b59b6' }

  const wordCloudData = topWords.slice(0, 20).map(w => ({
    name: w.word, value: w.count, sentiment_context: w.sentiment_context || '',
  }))

  return (
    <Spin spinning={loading}>
      <div className="page-header">DATA OVERVIEW</div>
      <div className="gold-header" style={{ marginBottom: 16 }}>Data Overview</div>

      <Row gutter={[16, 16]}>
        <Col span={24}>
          <Card title={`Overall Mentions (Total mentions: ${mentions.total_mentions.toLocaleString()})`}
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('mentions.csv', ['Date', 'Count'],
                mentions.daily.map(d => [d.date, d.count]))} />}>
            <ReactECharts option={mentionsChart} style={{ height: 300 }}
              onEvents={{ click: p => openDrawer(`Mentions: ${p.name}`, { date_from: p.name, date_to: p.name }) }} />
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={12}>
          <Card title="Volume by Source">
            <ReactECharts option={sourceChart} style={{ height: 280 }} />
          </Card>
        </Col>
        <Col span={12}>
          <Card title="Top Co-mentioned Words (Organic)"
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('top_words.csv', ['Word', 'Count'],
                topWords.map(w => [w.word, w.count]))} />}>
            {wordCloudData.length > 0 ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, justifyContent: 'center', padding: 20, alignItems: 'baseline' }}>
                {wordCloudData.map((w, i) => {
                  const maxCount = wordCloudData[0]?.value || 1
                  const ratio = w.value / maxCount
                  const fontSize = Math.max(13, Math.round(48 * ratio))
                  const sentColor = w.sentiment_context ? SENT_COLORS[w.sentiment_context] : null
                  return (
                    <span key={w.name}
                      onClick={() => openDrawer(`Word: ${w.name}`, { word: w.name })}
                      title={w.sentiment_context ? `Sentiment: ${w.sentiment_context}` : ''}
                      style={{
                        fontSize,
                        color: sentColor || (i === 0 ? '#222' : `hsl(40, ${40 + ratio * 40}%, ${30 + (1 - ratio) * 30}%)`),
                        fontWeight: ratio > 0.5 ? 700 : 400,
                        fontFamily: 'Oswald, sans-serif',
                        cursor: 'pointer',
                        transition: 'transform 0.15s',
                      }}
                      onMouseOver={e => e.target.style.transform = 'scale(1.1)'}
                      onMouseOut={e => e.target.style.transform = 'scale(1)'}
                    >{w.name.toUpperCase()}</span>
                  )
                })}
              </div>
            ) : (
              <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>No data yet</div>
            )}
          </Card>
        </Col>
      </Row>

      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={12}>
          <Card title="Top Topic Groups"
            extra={<Button icon={<DownloadOutlined />} size="small" type="text"
              onClick={() => downloadCSV('top_topics.csv', ['Topic', 'Percentage'],
                topTopics.map(t => [t.topic, t.percentage]))} />}>
            {topTopics.length > 0 ? (
              <ReactECharts option={{
                tooltip: { trigger: 'axis' },
                grid: { left: 180, right: 40, top: 10, bottom: 20 },
                xAxis: { type: 'value', name: '%' },
                yAxis: { type: 'category', data: topTopics.map(t => t.topic).reverse(), axisLabel: { width: 160, overflow: 'truncate' } },
                series: [{ type: 'bar', data: topTopics.map(t => t.percentage).reverse(), color: '#d4a843',
                  label: { show: true, position: 'right', formatter: '{c}%' } }],
              }} style={{ height: Math.max(280, topTopics.length * 32) }}
                onEvents={{ click: p => openDrawer(`Topic: ${p.name}`, { topic_name: p.name }) }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>No topics — run topic discovery first</div>
            )}
          </Card>
        </Col>
        <Col span={12}>
          <Card title="Executive Summary" style={{ height: '100%' }}>
            <Row gutter={16} style={{ marginBottom: 16 }}>
              <Col span={8}><Statistic title="Total Posts" value={mentions.total_mentions} /></Col>
              <Col span={8}><Statistic title="Sources" value={sources.sources.length} /></Col>
              <Col span={8}><Statistic title="Topics" value={topTopics.length} /></Col>
            </Row>
            {summaries?.overall ? (
              <div>
                <div style={{ fontWeight: 600, marginBottom: 4 }}>Key Themes:</div>
                <ul style={{ paddingLeft: 18, margin: '0 0 8px' }}>
                  {summaries.overall.overall_themes?.slice(0, 4).map((t, i) => (
                    <li key={i} style={{ fontSize: 13, marginBottom: 2 }}>{t}</li>
                  ))}
                </ul>
                {summaries.overall.overall_sentiment && (
                  <div style={{ fontSize: 13, color: '#666' }}>
                    <strong>Overall Tone:</strong> {summaries.overall.overall_sentiment}
                  </div>
                )}
              </div>
            ) : (
              <div style={{ color: '#999', fontSize: 13 }}>Run summarization to generate executive summary</div>
            )}
          </Card>
        </Col>
      </Row>

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
