import { useEffect, useState, useCallback } from 'react'
import { Row, Col, Card, Spin, Empty, Table, Tag, Button, Tabs } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'
import { filtersToParams } from '../utils/filterParams'

const INTENT_COLORS = ['#d4a843', '#5b8c5a', '#4a90d9', '#d94a4a', '#9b59b6', '#e67e22', '#1abc9c', '#95a5a6']

export default function Insights() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [intents, setIntents] = useState([])
  const [narratives, setNarratives] = useState([])
  const [claims, setClaims] = useState([])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((t, fp) => { setDrawerTitle(t); setDrawerFilters(fp); setDrawerOpen(true) }, [])

  useEffect(() => {
    if (!projectId) return
    setLoading(true)
    const fp = filtersToParams(filters)
    const topicParam = selectedTopics?.length ? selectedTopics.join(',') : undefined
    Promise.all([
      api.get('/analysis/intent-distribution', { params: { project_id: projectId, topic_names: topicParam, ...fp, ...(runId ? { run_id: runId } : {}) } }).catch(() => ({ data: [] })),
      api.get('/analysis/narrative-themes', { params: { project_id: projectId, limit: 30, topic_names: topicParam, ...fp, ...(runId ? { run_id: runId } : {}) } }).catch(() => ({ data: [] })),
      api.get('/analysis/claims', { params: { project_id: projectId, limit: 50, topic_names: topicParam, ...fp, ...(runId ? { run_id: runId } : {}) } }).catch(() => ({ data: [] })),
    ]).then(([iR, nR, cR]) => {
      setIntents(Array.isArray(iR.data) ? iR.data : [])
      setNarratives(Array.isArray(nR.data) ? nR.data : [])
      setClaims(Array.isArray(cR.data) ? cR.data : [])
      setLoading(false)
    })
  }, [filters.keyword, filters.source, filters.dateRange, projectId, selectedTopics, runId])

  // Intent pie
  const intentPie = {
    tooltip: { trigger: 'item', formatter: '{b}: {c} ({d}%)' },
    series: [{
      type: 'pie', radius: ['40%', '70%'],
      data: intents.map((d, i) => ({ name: d.intent, value: d.count, itemStyle: { color: INTENT_COLORS[i % INTENT_COLORS.length] } })),
      label: { formatter: '{b}\n{d}%' },
    }],
  }

  // Narrative bar
  const narrativeBar = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { left: 180 },
    xAxis: { type: 'value', name: 'Posts' },
    yAxis: { type: 'category', data: narratives.slice(0, 15).map(n => n.tag).reverse(), axisLabel: { width: 160, overflow: 'truncate' } },
    series: [{ type: 'bar', data: narratives.slice(0, 15).map(n => n.count).reverse(), color: '#4a90d9' }],
  }

  // Claims table
  const claimCols = [
    { title: 'Claim', dataIndex: 'claim', key: 'claim', width: '55%', ellipsis: true },
    { title: 'Source', dataIndex: 'source', key: 'source', width: '25%', ellipsis: true },
    { title: 'Sentiment', dataIndex: 'sentiment', key: 'sentiment', width: '10%',
      render: v => <Tag color={v === 'positive' ? 'green' : v === 'negative' ? 'red' : 'gold'}>{v}</Tag> },
    { title: 'Score', dataIndex: 'score', key: 'score', width: '10%', render: v => v?.toFixed(2) },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Intent, Narratives &amp; Claims</div>

      <Tabs defaultActiveKey="intent" items={[
        { key: 'intent', label: 'Intent Distribution', children: (
          <Row gutter={[16, 16]}>
            <Col span={12}>
              <Card title="Intent Breakdown" extra={
                <Button icon={<DownloadOutlined />} size="small" onClick={() =>
                  downloadCSV('intent_distribution.csv', ['Intent', 'Count', 'Percentage'],
                    intents.map(d => [d.intent, d.count, d.percentage]))} />}>
                {intents.length > 0 ? (
                  <ReactECharts option={intentPie} style={{ height: 380 }}
                    onEvents={{ click: p => openDrawer(`Intent: ${p.name}`, { intent: p.name }) }} />
                ) : <Empty />}
              </Card>
            </Col>
            <Col span={12}>
              <Card title="Intent Details">
                <Table dataSource={intents} rowKey="intent" size="small" pagination={false}
                  columns={[
                    { title: 'Intent', dataIndex: 'intent', key: 'intent' },
                    { title: 'Count', dataIndex: 'count', key: 'count', sorter: (a, b) => a.count - b.count, defaultSortOrder: 'descend' },
                    { title: '%', dataIndex: 'percentage', key: 'pct', render: v => `${v?.toFixed(1)}%` },
                  ]}
                  onRow={r => ({ onClick: () => openDrawer(`Intent: ${r.intent}`, { intent: r.intent }), style: { cursor: 'pointer' } })} />
              </Card>
            </Col>
          </Row>
        )},
        { key: 'narrative', label: 'Narrative Themes', children: (
          <Row gutter={[16, 16]}>
            <Col span={24}>
              <Card title="Top Narrative Themes" extra={
                <Button icon={<DownloadOutlined />} size="small" onClick={() =>
                  downloadCSV('narrative_themes.csv', ['Theme', 'Count'], narratives.map(n => [n.tag, n.count]))} />}>
                {narratives.length > 0 ? (
                  <ReactECharts option={narrativeBar} style={{ height: 420 }}
                    onEvents={{ click: p => openDrawer(`Narrative: ${p.name || narratives[narratives.length - 1 - p.dataIndex]?.tag}`,
                      { narrative_tag: narratives[narratives.length - 1 - p.dataIndex]?.tag }) }} />
                ) : <Empty />}
              </Card>
            </Col>
          </Row>
        )},
        { key: 'claims', label: 'Key Claims', children: (
          <Row gutter={[16, 16]}>
            <Col span={24}>
              <Card title="Extracted Claims" extra={
                <Button icon={<DownloadOutlined />} size="small" onClick={() =>
                  downloadCSV('claims.csv', ['Claim', 'Source', 'Sentiment', 'Score'],
                    claims.map(c => [c.claim, c.source, c.sentiment, c.score]))} />}>
                <Table dataSource={claims} columns={claimCols} rowKey={(_, i) => i} size="small"
                  pagination={{ pageSize: 15 }}
                  onRow={(r, i) => ({ onClick: () => openDrawer(`Claim from: ${r.source}`, { keyword: r.claim?.split(' ').slice(0, 3).join(' ') }), style: { cursor: 'pointer' } })} />
              </Card>
            </Col>
          </Row>
        )},
      ]} />

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
