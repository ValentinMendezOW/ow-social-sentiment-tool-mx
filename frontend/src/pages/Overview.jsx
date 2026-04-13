import { useEffect, useState } from 'react'
import { Row, Col, Card, Statistic, Spin, Tag, Table, Typography, Space } from 'antd'
import { MessageOutlined, CommentOutlined, FileTextOutlined, CalendarOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import ExportHtmlButton from '../components/ExportHtmlButton'

const { Text } = Typography
const SENT_COLORS = { positive: '#52c41a', negative: '#ff4d4f', neutral: '#8c8c8c', mixed: '#faad14' }

export default function Overview() {
  const { projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState(null)

  useEffect(() => {
    if (!runId) { setData(null); return }
    setLoading(true)
    api.get('/analysis/pipeline-overview', { params: { run_id: runId } })
      .then(r => setData(r.data))
      .catch(() => setData(null))
      .finally(() => setLoading(false))
  }, [runId])

  if (!data && !loading) {
    return (
      <div style={{ textAlign: 'center', padding: 60, color: '#999' }}>
        {runId ? 'Loading...' : 'Select an analysis run to view the data overview.'}
      </div>
    )
  }

  const d = data || {}
  const totalMentions = (d.total_posts || 0) + (d.total_comments || 0)
  const subs = d.subreddits || []
  const entities = d.entities || []
  const tags = d.tags || []
  const sentDist = d.sentiment_dist || []
  const daily = d.daily_volume || []

  // --- Charts ---
  const dailyChart = {
    tooltip: { trigger: 'axis' },
    grid: { left: 40, right: 20, top: 10, bottom: 20 },
    xAxis: { type: 'category', data: daily.map(d => d.date), axisLabel: { fontSize: 10 } },
    yAxis: { type: 'value', splitLine: { lineStyle: { type: 'dashed' } } },
    series: [{ type: 'bar', data: daily.map(d => d.count), itemStyle: { color: '#d4a843' } }],
  }

  const sentTotal = sentDist.reduce((a, s) => a + s.count, 0) || 1
  const sentPie = {
    tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
    series: [{
      type: 'pie', radius: ['45%', '70%'],
      data: sentDist.map(s => ({
        name: s.label, value: s.count,
        itemStyle: { color: SENT_COLORS[s.label] || '#999' },
      })),
      label: { formatter: '{b}\n{d}%', fontSize: 11 },
    }],
  }

  const subBar = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 120, right: 20, top: 5, bottom: 5 },
    xAxis: { type: 'value' },
    yAxis: {
      type: 'category',
      data: subs.slice(0, 15).map(s => `r/${s.name}`).reverse(),
      axisLabel: { width: 100, overflow: 'truncate', fontSize: 11 },
    },
    series: [{
      type: 'bar',
      data: subs.slice(0, 15).map(s => s.count).reverse(),
      itemStyle: { color: '#4a90d9' },
    }],
  }

  const entityBar = {
    tooltip: {
      trigger: 'axis', axisPointer: { type: 'shadow' },
      formatter: params => {
        const ent = entities[entities.length - 1 - params[0]?.dataIndex]
        if (!ent) return ''
        return `<b>${ent.name}</b><br/>` +
          `Total: ${ent.count}<br/>` +
          `<span style="color:${SENT_COLORS.positive}">Positive: ${ent.positive}</span><br/>` +
          `<span style="color:${SENT_COLORS.negative}">Negative: ${ent.negative}</span><br/>` +
          `Neutral: ${ent.neutral}`
      },
    },
    grid: { left: 130, right: 20, top: 5, bottom: 5 },
    xAxis: { type: 'value' },
    yAxis: {
      type: 'category',
      data: entities.slice(0, 20).map(e => e.name).reverse(),
      axisLabel: { width: 110, overflow: 'truncate', fontSize: 11 },
    },
    series: [
      { name: 'Positive', type: 'bar', stack: 'total', data: entities.slice(0, 20).map(e => e.positive).reverse(), color: SENT_COLORS.positive },
      { name: 'Neutral', type: 'bar', stack: 'total', data: entities.slice(0, 20).map(e => e.neutral).reverse(), color: SENT_COLORS.neutral },
      { name: 'Negative', type: 'bar', stack: 'total', data: entities.slice(0, 20).map(e => e.negative).reverse(), color: SENT_COLORS.negative },
    ],
  }

  const tagBar = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 160, right: 20, top: 5, bottom: 5 },
    xAxis: { type: 'value' },
    yAxis: {
      type: 'category',
      data: tags.slice(0, 20).map(t => t.name).reverse(),
      axisLabel: { width: 140, overflow: 'truncate', fontSize: 11 },
    },
    series: [{
      type: 'bar',
      data: tags.slice(0, 20).map(t => t.count).reverse(),
      itemStyle: { color: '#d4a843' },
    }],
  }

  return (
    <Spin spinning={loading}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <span style={{ fontWeight: 600, fontSize: 16 }}>Data Overview</span>
        <ExportHtmlButton page="overview" params={{ run_id: runId, project_id: projectId }} />
      </div>

      {/* KPI cards */}
      <Row gutter={[16, 16]}>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Threads" value={d.total_threads || 0}
              prefix={<FileTextOutlined />} valueStyle={{ fontSize: 22 }} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Posts" value={d.total_posts || 0}
              prefix={<MessageOutlined />} valueStyle={{ fontSize: 22 }} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Comments" value={d.total_comments || 0}
              prefix={<CommentOutlined />} valueStyle={{ fontSize: 22 }} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Total Mentions" value={totalMentions}
              valueStyle={{ fontSize: 22, color: '#d4a843' }} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Entities" value={entities.length}
              valueStyle={{ fontSize: 22 }} />
          </Card>
        </Col>
        <Col span={4}>
          <Card size="small">
            <Statistic title="Tags" value={tags.length}
              valueStyle={{ fontSize: 22 }} />
          </Card>
        </Col>
      </Row>

      {/* Date range + subreddits count */}
      {d.date_range?.min && (
        <div style={{ margin: '12px 0', fontSize: 12, color: '#888' }}>
          <CalendarOutlined /> Date range: <Text strong>{d.date_range.min}</Text> → <Text strong>{d.date_range.max}</Text>
          &nbsp;&nbsp;·&nbsp;&nbsp;
          {subs.length} subreddit{subs.length !== 1 ? 's' : ''}
        </div>
      )}

      {/* Daily volume + Sentiment */}
      <Row gutter={[16, 16]} style={{ marginTop: 12 }}>
        <Col span={16}>
          <Card size="small" title="Thread Volume Over Time">
            {daily.length > 0 ? (
              <ReactECharts option={dailyChart} style={{ height: 220 }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>No date data</div>
            )}
          </Card>
        </Col>
        <Col span={8}>
          <Card size="small" title="Sentiment Distribution">
            {sentDist.length > 0 ? (
              <ReactECharts option={sentPie} style={{ height: 220 }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 40, color: '#999' }}>No sentiment data</div>
            )}
          </Card>
        </Col>
      </Row>

      {/* Subreddits + Entities */}
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={10}>
          <Card size="small" title={`Threads by Subreddit (${subs.length})`}>
            {subs.length > 0 ? (
              <ReactECharts option={subBar}
                style={{ height: Math.max(200, Math.min(15, subs.length) * 28 + 20) }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 30, color: '#999' }}>No subreddit data</div>
            )}
          </Card>
        </Col>
        <Col span={14}>
          <Card size="small" title={`Top Entities (${entities.length})`}>
            {entities.length > 0 ? (
              <ReactECharts option={entityBar}
                style={{ height: Math.max(250, Math.min(20, entities.length) * 26 + 20) }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 30, color: '#999' }}>No entity data</div>
            )}
          </Card>
        </Col>
      </Row>

      {/* Tags */}
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={14}>
          <Card size="small" title={`Top Tags (${tags.length})${d.has_consolidated_tags ? ' — consolidated' : ''}`}>
            {tags.length > 0 ? (
              <ReactECharts option={tagBar}
                style={{ height: Math.max(250, Math.min(20, tags.length) * 26 + 20) }} />
            ) : (
              <div style={{ textAlign: 'center', padding: 30, color: '#999' }}>No tag data</div>
            )}
          </Card>
        </Col>
        <Col span={10}>
          <Card size="small" title="Breakdown Tables" bodyStyle={{ padding: '4px 12px' }}>
            <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Subreddits</Text>
            <Table dataSource={subs.slice(0, 10)} rowKey="name" size="small" pagination={false}
              style={{ marginBottom: 12 }}
              columns={[
                { title: 'Subreddit', dataIndex: 'name', render: v => `r/${v}`, ellipsis: true },
                { title: 'Threads', dataIndex: 'count', width: 70, align: 'right' },
              ]} />

            <Text type="secondary" style={{ fontSize: 11, fontWeight: 600 }}>Top Entities</Text>
            <Table dataSource={entities.slice(0, 10)} rowKey="name" size="small" pagination={false}
              columns={[
                { title: 'Entity', dataIndex: 'name', ellipsis: true },
                { title: 'Mentions', dataIndex: 'count', width: 70, align: 'right' },
                { title: 'Sent', key: 'sent', width: 70,
                  render: (_, r) => {
                    const t = r.count || 1
                    const ratio = r.positive / t
                    return <span style={{ color: ratio > 0.5 ? '#52c41a' : ratio < 0.3 ? '#ff4d4f' : '#d4a843', fontWeight: 600 }}>
                      {Math.round(ratio * 100)}% +
                    </span>
                  },
                },
              ]} />
          </Card>
        </Col>
      </Row>
    </Spin>
  )
}
