import { useEffect, useState, useCallback } from 'react'
import { Row, Col, Card, Spin, Empty, Table, Tag, Button } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

const SENT_COLORS = { positive: '#5b8c5a', neutral: '#d4a843', negative: '#d94a4a', mixed: '#9b59b6' }

export default function Entities() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [entities, setEntities] = useState([])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((t, fp) => { setDrawerTitle(t); setDrawerFilters(fp); setDrawerOpen(true) }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    const topicParam = selectedTopics?.length ? selectedTopics.join(',') : undefined
    api.get('/analysis/entity-mentions', { params: { project_id: projectId, limit: 50, topic_names: topicParam, ...filtersToParams(filters), ...(runId ? { run_id: runId } : {}) } })
      .then(r => setEntities(Array.isArray(r.data) ? r.data : []))
      .catch(() => setEntities([]))
      .finally(() => setLoading(false))
  }, [filters.keyword, filters.source, filters.dateRange, projectId, selectedTopics, runId])

  const barOpt = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 140 },
    xAxis: { type: 'value', name: 'Mentions' },
    yAxis: { type: 'category', data: entities.slice(0, 20).map(e => e.entity_name).reverse(), axisLabel: { width: 120, overflow: 'truncate' } },
    series: [{
      type: 'bar', data: entities.slice(0, 20).map(e => ({
        value: e.mention_count,
        itemStyle: { color: SENT_COLORS[e.avg_sentiment > 0.2 ? 'positive' : e.avg_sentiment < -0.2 ? 'negative' : 'neutral'] }
      })).reverse(),
    }],
  }

  const sentScatter = {
    tooltip: { formatter: p => `${p.data[2]}<br/>Mentions: ${p.data[0]}<br/>Avg Sentiment: ${p.data[1].toFixed(2)}` },
    xAxis: { type: 'value', name: 'Mentions' },
    yAxis: { type: 'value', name: 'Avg Sentiment', min: -1, max: 1 },
    series: [{
      type: 'scatter', symbolSize: d => Math.max(8, Math.min(40, d[0] * 2)),
      data: entities.map(e => [e.mention_count, e.avg_sentiment, e.entity_name]),
      itemStyle: { color: '#d4a843' },
      label: { show: true, formatter: p => p.data[2], position: 'right', fontSize: 10 },
    }],
  }

  const columns = [
    { title: 'Entity', dataIndex: 'entity_name', key: 'entity_name', sorter: (a, b) => a.entity_name.localeCompare(b.entity_name) },
    { title: 'Type', dataIndex: 'entity_type', key: 'entity_type', render: v => <Tag>{v}</Tag> },
    { title: 'Mentions', dataIndex: 'mention_count', key: 'mention_count', sorter: (a, b) => a.mention_count - b.mention_count, defaultSortOrder: 'descend' },
    { title: 'Avg Sentiment', dataIndex: 'avg_sentiment', key: 'avg_sentiment', sorter: (a, b) => a.avg_sentiment - b.avg_sentiment,
      render: v => <span style={{ color: v > 0.2 ? '#5b8c5a' : v < -0.2 ? '#d94a4a' : '#d4a843', fontWeight: 600 }}>{v?.toFixed(2)}</span> },
    { title: 'Role', dataIndex: 'role', key: 'role', render: v => v && <Tag color="blue">{v}</Tag> },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Entity Analysis</div>
      <Row gutter={[16, 16]}>
        <Col span={12}>
          <Card title="Top Entities by Mentions" extra={
            <Button icon={<DownloadOutlined />} size="small" onClick={() =>
              downloadCSV('entity_mentions.csv', ['Entity', 'Type', 'Mentions', 'Avg Sentiment', 'Role'],
                entities.map(e => [e.entity_name, e.entity_type, e.mention_count, e.avg_sentiment, e.role]))} />}>
            {entities.length > 0 ? (
              <ReactECharts option={barOpt} style={{ height: 450 }}
                onEvents={{ click: p => openDrawer(`Entity: ${p.name || entities[entities.length - 1 - p.dataIndex]?.entity_name}`,
                  { entity: entities[entities.length - 1 - p.dataIndex]?.entity_name }) }} />
            ) : <Empty />}
          </Card>
        </Col>
        <Col span={12}>
          <Card title="Entity Sentiment Landscape">
            {entities.length > 0 ? (
              <ReactECharts option={sentScatter} style={{ height: 450 }}
                onEvents={{ click: p => openDrawer(`Entity: ${p.data[2]}`, { entity: p.data[2] }) }} />
            ) : <Empty />}
          </Card>
        </Col>
      </Row>
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col span={24}>
          <Card title="Entity Details">
            <Table dataSource={entities} columns={columns} rowKey="entity_name" size="small"
              pagination={{ pageSize: 15 }}
              onRow={r => ({ onClick: () => openDrawer(`Entity: ${r.entity_name}`, { entity: r.entity_name }), style: { cursor: 'pointer' } })} />
          </Card>
        </Col>
      </Row>
      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
