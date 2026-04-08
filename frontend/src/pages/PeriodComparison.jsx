import { useEffect, useState, useCallback } from 'react'
import { Row, Col, Card, Spin, Empty, Table, Tag, Select, DatePicker, Button, Space } from 'antd'
import { SwapOutlined, DownloadOutlined, ArrowUpOutlined, ArrowDownOutlined } from '@ant-design/icons'
import ReactECharts from 'echarts-for-react'
import { useOutletContext } from 'react-router-dom'
import api from '../api/client'
import PostsDrawer from '../components/PostsDrawer'
import { downloadCSV } from '../utils/csvExport'

const { RangePicker } = DatePicker

const DIMENSION_OPTIONS = [
  { value: 'keywords', label: 'Keywords' },
  { value: 'topics', label: 'Topics' },
  { value: 'entities', label: 'Entities' },
  { value: 'sentiment', label: 'Sentiment Labels' },
]

export default function PeriodComparison() {
  const { filters, selectedTopics, projectId, runId } = useOutletContext()
  const [loading, setLoading] = useState(false)
  const [data, setData] = useState(null)
  const [dimension, setDimension] = useState('keywords')
  const [rangeA, setRangeA] = useState(null)
  const [rangeB, setRangeB] = useState(null)

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drawerFilters, setDrawerFilters] = useState({})
  const openDrawer = useCallback((t, fp) => { setDrawerTitle(t); setDrawerFilters(fp); setDrawerOpen(true) }, [])

  const canCompare = rangeA?.length === 2 && rangeB?.length === 2

  const runComparison = useCallback(() => {
    if (!canCompare) return
    setLoading(true)
    api.get('/analysis/period-comparison', {
      params: {
        project_id: projectId,
        period_a_from: rangeA[0].format('YYYY-MM-DD'),
        period_a_to: rangeA[1].format('YYYY-MM-DD'),
        period_b_from: rangeB[0].format('YYYY-MM-DD'),
        period_b_to: rangeB[1].format('YYYY-MM-DD'),
        dimension,
        limit: 25,
        ...(runId ? { run_id: runId } : {}),
      }
    }).then(r => { setData(r.data); setLoading(false) })
      .catch(() => { setData(null); setLoading(false) })
  }, [canCompare, rangeA, rangeB, dimension, projectId, runId])

  const items = data?.items || []

  const drillFilter = (name) => {
    const fp = {}
    if (dimension === 'keywords') fp.word = name
    else if (dimension === 'topics') fp.topic_name = name
    else if (dimension === 'entities') fp.entity = name
    else if (dimension === 'sentiment') fp.sentiment = name
    return fp
  }

  const barOpt = {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { data: ['Period A', 'Period B'] },
    grid: { left: 140, right: 40, top: 40, bottom: 20 },
    xAxis: { type: 'value' },
    yAxis: { type: 'category', data: items.slice(0, 15).map(i => i.name).reverse(),
             axisLabel: { width: 120, overflow: 'truncate' } },
    series: [
      { name: 'Period A', type: 'bar', data: items.slice(0, 15).map(i => i.count_a).reverse(), color: '#8c8c8c' },
      { name: 'Period B', type: 'bar', data: items.slice(0, 15).map(i => i.count_b).reverse(), color: '#d4a843' },
    ],
  }

  const columns = [
    { title: 'Name', dataIndex: 'name', key: 'name', ellipsis: true },
    { title: 'Period A', dataIndex: 'count_a', key: 'count_a', width: 90, align: 'right' },
    { title: 'Period B', dataIndex: 'count_b', key: 'count_b', width: 90, align: 'right' },
    { title: 'Delta', dataIndex: 'delta', key: 'delta', width: 90, align: 'right',
      sorter: (a, b) => a.delta - b.delta,
      render: v => (
        <span style={{ color: v > 0 ? '#52c41a' : v < 0 ? '#ff4d4f' : '#8c8c8c', fontWeight: 600 }}>
          {v > 0 ? '+' : ''}{v}
        </span>
      ),
    },
    { title: '% Change', dataIndex: 'pct_change', key: 'pct_change', width: 110, align: 'right',
      sorter: (a, b) => a.pct_change - b.pct_change,
      render: v => (
        <span style={{ color: v > 0 ? '#52c41a' : v < 0 ? '#ff4d4f' : '#8c8c8c' }}>
          {v > 0 && <ArrowUpOutlined />}{v < 0 && <ArrowDownOutlined />} {Math.abs(v)}%
        </span>
      ),
    },
  ]

  return (
    <Spin spinning={loading}>
      <div style={{ marginBottom: 16, fontWeight: 600, fontSize: 16 }}>Period-over-Period Comparison</div>

      <Card size="small" style={{ marginBottom: 16 }}>
        <Space wrap size={12}>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>Period A (baseline)</div>
            <RangePicker value={rangeA} onChange={setRangeA} size="small" />
          </div>
          <SwapOutlined style={{ fontSize: 18, color: '#d4a843', marginTop: 18 }} />
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>Period B (comparison)</div>
            <RangePicker value={rangeB} onChange={setRangeB} size="small" />
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 4 }}>Dimension</div>
            <Select value={dimension} onChange={setDimension} style={{ width: 140 }} size="small"
              options={DIMENSION_OPTIONS} />
          </div>
          <Button type="primary" onClick={runComparison} disabled={!canCompare}
            style={{ marginTop: 18 }}>Compare</Button>
        </Space>
      </Card>

      {data ? (
        <Row gutter={[16, 16]}>
          <Col span={14}>
            <Card title={`${data.dimension} — ${data.period_a} vs ${data.period_b}`} size="small"
              extra={<Button icon={<DownloadOutlined />} size="small" onClick={() =>
                downloadCSV('period_comparison.csv', ['Name', 'Period A', 'Period B', 'Delta', '% Change'],
                  items.map(i => [i.name, i.count_a, i.count_b, i.delta, i.pct_change]))} />}>
              {items.length > 0 ? (
                <ReactECharts option={barOpt} style={{ height: 420 }}
                  onEvents={{ click: p => {
                    const name = items.slice(0, 15).reverse()[p.dataIndex]?.name
                    if (name) openDrawer(`${dimension}: ${name}`, drillFilter(name))
                  }}} />
              ) : <Empty description="No data for selected periods" />}
            </Card>
          </Col>
          <Col span={10}>
            <Card title="Comparison Details" size="small">
              <Table dataSource={items} columns={columns} rowKey="name" size="small"
                pagination={{ pageSize: 15 }}
                onRow={r => ({ onClick: () => openDrawer(`${dimension}: ${r.name}`, drillFilter(r.name)), style: { cursor: 'pointer' } })} />
            </Card>
          </Col>
        </Row>
      ) : (
        <Card>
          <Empty description="Select two date ranges and click Compare" />
        </Card>
      )}

      <PostsDrawer open={drawerOpen} onClose={() => setDrawerOpen(false)}
        title={drawerTitle} filterParams={drawerFilters} projectId={projectId} globalFilters={filters} runId={runId} />
    </Spin>
  )
}
